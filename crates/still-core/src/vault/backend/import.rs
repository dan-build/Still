//! Importing a CSV export's rows (v0.13.0): new Lenses holding them, added
//! in one write like any other change. The rows come from
//! `crate::import::parse`, which has already refused anything the backend
//! wouldn't keep.

use super::*;
use crate::import::{Kind, Parsed, Row, Skipped, Source};

/// Where the rows go.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportTarget {
    /// The new Lens's name; with `per_folder`, the Lens for rows with no folder.
    pub name: String,
    /// One new Lens per folder (in the order folders first appear), named after it.
    pub per_folder: bool,
    /// Import rows that look like duplicates too.
    pub include_duplicates: bool,
}

/// What an import added.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Imported {
    pub lenses: usize,
    /// Notes saved from password rows count as secrets of their own.
    pub secrets: usize,
}

/// A staged import as the page sees it: no password or note text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Preview {
    pub source: Source,
    pub rows: Vec<PreviewRow>,
    pub skipped: Vec<Skipped>,
    pub one_time_codes: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreviewRow {
    pub label: String,
    pub kind: Kind,
    pub username: String,
    pub url: String,
    pub folder: String,
    /// Its notes will be saved as a note of their own.
    pub has_notes: bool,
    pub duplicate: bool,
}

/// A password's notes are saved as a note with this label.
pub fn notes_label(label: &str) -> String {
    format!("{label} (notes)")
}

impl<S: Storage, K: Keys> Backend<S, K> {
    /// Keeps a parsed export until it's confirmed or cancelled, replacing
    /// any other, and returns what it holds. Lock drops it.
    pub fn import_stage(&mut self, parsed: Parsed) -> Result<Preview, VaultError> {
        let duplicates = self.import_duplicates(&parsed.rows)?;
        let preview = Preview {
            source: parsed.source,
            rows: parsed
                .rows
                .iter()
                .zip(duplicates)
                .map(|(row, duplicate)| PreviewRow {
                    label: row.label.clone(),
                    kind: row.kind,
                    username: row.username.clone(),
                    url: row.url.clone(),
                    folder: row.folder.clone(),
                    has_notes: row.notes.is_some(),
                    duplicate,
                })
                .collect(),
            skipped: parsed.skipped.clone(),
            one_time_codes: parsed.one_time_codes,
        };
        let session = self.session.as_mut().ok_or(VaultError::Locked)?;
        session.import = Some(parsed);
        Ok(preview)
    }

    /// Imports the staged export. It stays staged if the write fails, so it
    /// can be tried again.
    pub fn import_confirm(&mut self, target: &ImportTarget) -> Result<Imported, VaultError> {
        let session = self.session.as_mut().ok_or(VaultError::Locked)?;
        let parsed = session.import.take().ok_or(VaultError::NothingChosen)?;
        let result = self.import_rows(&parsed.rows, target);
        if result.is_err() {
            if let Some(session) = self.session.as_mut() {
                session.import = Some(parsed);
            }
        }
        result
    }

    /// Drops the staged export, if any.
    pub fn import_cancel(&mut self) {
        if let Some(session) = self.session.as_mut() {
            session.import = None;
        }
    }

    /// For each row, whether it looks like a duplicate: the same kind, label,
    /// username and website as a secret in a Lens that opened, or as an
    /// earlier row. Passwords aren't compared.
    pub fn import_duplicates(&self, rows: &[Row]) -> Result<Vec<bool>, VaultError> {
        let session = self.session.as_ref().ok_or(VaultError::Locked)?;
        let mut seen: HashSet<(String, String, String, String)> = session
            .lists
            .lenses
            .iter()
            .filter(|lens| id_of(lens).is_some_and(|id| session.readable.contains(id)))
            .flat_map(items_of)
            .map(|item| {
                let text =
                    |key| js_trim(item.get(key).and_then(Value::as_str).unwrap_or("")).to_owned();
                (text("type"), text("label"), text("username"), text("url"))
            })
            .collect();
        Ok(rows
            .iter()
            .map(|row| {
                !seen.insert((
                    row.kind.code().to_owned(),
                    row.label.clone(),
                    row.username.clone(),
                    row.url.clone(),
                ))
            })
            .collect())
    }

    /// Adds the rows as new Lenses at the top of the list, in one write: if
    /// it fails, nothing changes.
    pub fn import_rows(
        &mut self,
        rows: &[Row],
        target: &ImportTarget,
    ) -> Result<Imported, VaultError> {
        let name = js_trim(&target.name);
        if name.is_empty() {
            return Err(VaultError::EmptyName);
        }
        let duplicates = self.import_duplicates(rows)?;
        let mut groups: Vec<(&str, Vec<&Row>)> = Vec::new();
        for (row, duplicate) in rows.iter().zip(duplicates) {
            if duplicate && !target.include_duplicates {
                continue;
            }
            let lens_name = if target.per_folder && !row.folder.is_empty() {
                row.folder.as_str()
            } else {
                name
            };
            match groups.iter_mut().find(|(n, _)| *n == lens_name) {
                Some((_, group)) => group.push(row),
                None => groups.push((lens_name, vec![row])),
            }
        }
        if groups.is_empty() {
            return Ok(Imported {
                lenses: 0,
                secrets: 0,
            });
        }

        let created_at = time::to_iso((self.clock)());
        let session = self.session.as_mut().ok_or(VaultError::Locked)?;
        let mut new_lenses = Vec::with_capacity(groups.len());
        let mut ids = Vec::with_capacity(groups.len());
        let mut secrets = 0;
        for (lens_name, group) in groups {
            let id = new_id();
            let encrypted_master_key = session.keys.new_lens_key(&id);
            let mut items = Vec::new();
            for row in group {
                let details = Details {
                    username: Some(row.username.clone()),
                    url: Some(row.url.clone()),
                };
                let details = details.stored(row.kind.code())?;
                items.push(with_details(
                    &json!({
                        "id": new_id(),
                        "label": row.label,
                        "type": row.kind.code(),
                        "encryptedValue": session.encrypt(&id, &row.value)?,
                    }),
                    details,
                ));
                if let Some(notes) = &row.notes {
                    items.push(json!({
                        "id": new_id(),
                        "label": notes_label(&row.label),
                        "type": Kind::Note.code(),
                        "encryptedValue": session.encrypt(&id, notes)?,
                    }));
                }
            }
            secrets += items.len();
            new_lenses.push(json!({
                "id": id,
                "name": lens_name,
                "createdAt": created_at,
                "itemCount": items.len(),
                "encryptedMasterKey": encrypted_master_key,
                "items": items,
            }));
            ids.push(id);
        }
        let lenses = new_lenses.len();
        new_lenses.extend(session.lists.lenses.iter().cloned());
        self.write(Change {
            lenses: Some(new_lenses),
            bin: None,
        })?;
        if let Some(session) = self.session.as_mut() {
            session.readable.extend(ids);
        }
        Ok(Imported { lenses, secrets })
    }
}
