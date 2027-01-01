//! Reading another password manager's CSV export, to import it (v0.13.0).
//!
//! The source is told by the header row: each exporter writes its own
//! column names, matched here in any order and any case. Every row becomes a
//! password or a note, or is skipped with a reason; nothing is fixed up
//! silently. Passwords and notes are kept exactly as exported (a password's
//! spaces can matter), only labels, usernames, websites and folders are
//! trimmed.
//!
//! The caller owns the file's bytes and wipes them once this returns. The
//! `csv` crate's own buffers hold copies that can't be wiped (SECURITY.md).

use crate::crypto::is_js_whitespace;
use crate::session::SecretText;
use crate::vault::backend::{URL_MAX, USERNAME_MAX};
use crate::vault::model::js_trim;

/// The largest file read: far more than any real export.
pub const FILE_MAX: usize = 10 * 1024 * 1024;
/// The most rows read, not counting the header.
pub const ROWS_MAX: usize = 10_000;

/// Which password manager wrote the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    ApplePasswords,
    Chrome,
    Firefox,
    Bitwarden,
    OnePassword,
    KeePassXc,
    LastPass,
    ProtonPass,
}

impl Source {
    pub fn code(self) -> &'static str {
        match self {
            Self::ApplePasswords => "apple-passwords",
            Self::Chrome => "chrome",
            Self::Firefox => "firefox",
            Self::Bitwarden => "bitwarden",
            Self::OnePassword => "1password",
            Self::KeePassXc => "keepassxc",
            Self::LastPass => "lastpass",
            Self::ProtonPass => "proton-pass",
        }
    }
}

/// What a row becomes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Password,
    Note,
}

impl Kind {
    /// The stored item type.
    pub fn code(self) -> &'static str {
        match self {
            Self::Password => "password",
            Self::Note => "note",
        }
    }
}

/// A row that will be imported.
#[derive(Debug)]
pub struct Row {
    /// The file line the row starts on (1 is the header).
    pub line: u64,
    /// Never empty: a blank title falls back to the website, then the username.
    pub label: String,
    pub kind: Kind,
    /// The password, or the note's text. Never blank.
    pub value: SecretText,
    /// A password's username and website, trimmed; empty means none. Within
    /// USERNAME_MAX and URL_MAX.
    pub username: String,
    pub url: String,
    /// A password's notes, saved as a note of their own (passwords have no
    /// notes field). Never blank.
    pub notes: Option<SecretText>,
    /// The exporter's folder, group or vault, trimmed; empty means none.
    pub folder: String,
}

/// Why a row isn't imported.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkipReason {
    /// A login with a blank password (a passkey, or just a saved username).
    NoPassword,
    /// A note with no text.
    EmptyNote,
    /// A card, an identity or another kind Still doesn't keep.
    Unsupported,
    UsernameTooLong,
    UrlTooLong,
}

impl SkipReason {
    pub fn code(self) -> &'static str {
        match self {
            Self::NoPassword => "no-password",
            Self::EmptyNote => "empty-note",
            Self::Unsupported => "unsupported",
            Self::UsernameTooLong => "username-too-long",
            Self::UrlTooLong => "url-too-long",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Skipped {
    pub line: u64,
    /// The row's title as exported, trimmed (may be empty).
    pub label: String,
    pub reason: SkipReason,
}

#[derive(Debug)]
pub struct Parsed {
    pub source: Source,
    pub rows: Vec<Row>,
    pub skipped: Vec<Skipped>,
    /// Imported rows that had a one-time-code secret, which Still doesn't keep.
    pub one_time_codes: usize,
}

/// Why a file can't be imported at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImportError {
    TooLarge,
    NotUtf8,
    /// The header row isn't one of the exports Still knows.
    UnknownFormat,
    /// Not valid CSV, or a row with a different number of fields, at this line.
    Malformed {
        line: u64,
    },
    TooManyRows,
    /// A header and no rows.
    Empty,
}

impl ImportError {
    pub fn code(self) -> &'static str {
        match self {
            Self::TooLarge => "too-large",
            Self::NotUtf8 => "not-utf8",
            Self::UnknownFormat => "unknown-format",
            Self::Malformed { .. } => "malformed",
            Self::TooManyRows => "too-many-rows",
            Self::Empty => "empty",
        }
    }
}

/// Where each field is, by column index.
#[derive(Default)]
struct Columns {
    label: Option<usize>,
    url: Option<usize>,
    username: Option<usize>,
    password: usize,
    notes: Option<usize>,
    folder: Option<usize>,
    kind: Option<usize>,
    one_time_code: Option<usize>,
    /// Proton Pass keeps an email apart from the username.
    email: Option<usize>,
}

/// Reads a CSV export.
pub fn parse(bytes: &[u8]) -> Result<Parsed, ImportError> {
    if bytes.len() > FILE_MAX {
        return Err(ImportError::TooLarge);
    }
    let text = std::str::from_utf8(bytes).map_err(|_| ImportError::NotUtf8)?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(false)
        .from_reader(text.as_bytes());
    let names: Vec<String> = reader
        .headers()
        .map_err(|e| malformed(&e))?
        .iter()
        .map(|name| js_trim(name).to_lowercase())
        .collect();
    let (source, columns) = detect(&names).ok_or(ImportError::UnknownFormat)?;

    let mut parsed = Parsed {
        source,
        rows: Vec::new(),
        skipped: Vec::new(),
        one_time_codes: 0,
    };
    let mut count = 0;
    for record in reader.records() {
        let record = record.map_err(|e| malformed(&e))?;
        count += 1;
        if count > ROWS_MAX {
            return Err(ImportError::TooManyRows);
        }
        let line = record.position().map_or(0, csv::Position::line);
        let field = |index: Option<usize>| index.and_then(|i| record.get(i)).unwrap_or("");
        read_row(source, &columns, line, &field, &mut parsed);
    }
    if count == 0 {
        return Err(ImportError::Empty);
    }
    Ok(parsed)
}

fn malformed(error: &csv::Error) -> ImportError {
    let line = error.position().map_or(0, csv::Position::line);
    ImportError::Malformed { line }
}

/// Finds the source from its column names (lowercase), most distinctive first.
fn detect(names: &[String]) -> Option<(Source, Columns)> {
    let col = |name: &str| names.iter().position(|n| n == name);
    let has = |name: &str| col(name).is_some();

    if let Some(password) = col("login_password") {
        return Some((
            Source::Bitwarden,
            Columns {
                label: col("name"),
                url: col("login_uri"),
                username: col("login_username"),
                password,
                notes: col("notes"),
                folder: col("folder"),
                kind: Some(col("type")?),
                one_time_code: col("login_totp"),
                email: None,
            },
        ));
    }
    let password = col("password")?;
    let source = if has("vault") && has("type") && has("email") {
        Source::ProtonPass
    } else if has("grouping") && has("extra") {
        Source::LastPass
    } else if has("group") && has("title") {
        Source::KeePassXc
    } else if has("httprealm") || has("formactionorigin") {
        Source::Firefox
    } else if has("title") && (has("archived") || has("tags") || has("favorite")) {
        Source::OnePassword
    } else if has("title") {
        Source::ApplePasswords
    } else if has("name") {
        Source::Chrome
    } else {
        return None;
    };
    let columns = match source {
        Source::ProtonPass => Columns {
            label: col("name"),
            url: col("url"),
            username: col("username"),
            password,
            notes: col("note"),
            folder: col("vault"),
            kind: col("type"),
            one_time_code: col("totp"),
            email: col("email"),
        },
        Source::LastPass => Columns {
            label: col("name"),
            url: col("url"),
            username: col("username"),
            password,
            notes: col("extra"),
            folder: col("grouping"),
            one_time_code: col("totp"),
            ..Columns::default()
        },
        Source::KeePassXc => Columns {
            label: col("title"),
            url: col("url"),
            username: col("username"),
            password,
            notes: col("notes"),
            folder: col("group"),
            one_time_code: col("totp"),
            ..Columns::default()
        },
        Source::Firefox => Columns {
            url: col("url"),
            username: col("username"),
            password,
            ..Columns::default()
        },
        Source::OnePassword | Source::ApplePasswords => Columns {
            label: col("title"),
            url: col("url"),
            username: col("username"),
            password,
            notes: col("notes"),
            one_time_code: col("otpauth"),
            ..Columns::default()
        },
        Source::Chrome => Columns {
            label: col("name"),
            url: col("url"),
            username: col("username"),
            password,
            notes: col("note"),
            ..Columns::default()
        },
        Source::Bitwarden => unreachable!("matched above"),
    };
    // Every source but Firefox names its entries; Firefox has the website.
    if columns.url.is_none() || columns.username.is_none() {
        return None;
    }
    Some((source, columns))
}

fn read_row<'r>(
    source: Source,
    columns: &Columns,
    line: u64,
    field: &dyn Fn(Option<usize>) -> &'r str,
    parsed: &mut Parsed,
) {
    let title = js_trim(field(columns.label)).to_owned();
    let skip = |parsed: &mut Parsed, reason| {
        parsed.skipped.push(Skipped {
            line,
            label: title.clone(),
            reason,
        });
    };
    let url = js_trim(field(columns.url));
    let notes = field(columns.notes);

    let kind = match source {
        Source::Bitwarden | Source::ProtonPass => match js_trim(field(columns.kind)) {
            "login" => Kind::Password,
            "note" => Kind::Note,
            _ => return skip(parsed, SkipReason::Unsupported),
        },
        // LastPass exports secure notes with this website; a note with a
        // NoteType is a card, an address or another kind of record.
        Source::LastPass if url == "http://sn" => {
            if notes.starts_with("NoteType:") {
                return skip(parsed, SkipReason::Unsupported);
            }
            Kind::Note
        }
        _ => Kind::Password,
    };

    if kind == Kind::Note {
        if is_blank(notes) {
            return skip(parsed, SkipReason::EmptyNote);
        }
        parsed.rows.push(Row {
            line,
            label: if title.is_empty() {
                "Imported note".to_owned()
            } else {
                title
            },
            kind,
            value: SecretText::from(notes.to_owned()),
            username: String::new(),
            url: String::new(),
            notes: None,
            folder: folder(source, field(columns.folder)),
        });
        return;
    }

    let password = field(Some(columns.password));
    if is_blank(password) {
        return skip(parsed, SkipReason::NoPassword);
    }
    let mut username = js_trim(field(columns.username));
    if username.is_empty() {
        username = js_trim(field(columns.email));
    }
    if username.encode_utf16().count() > USERNAME_MAX {
        return skip(parsed, SkipReason::UsernameTooLong);
    }
    if url.encode_utf16().count() > URL_MAX {
        return skip(parsed, SkipReason::UrlTooLong);
    }
    if !js_trim(field(columns.one_time_code)).is_empty() {
        parsed.one_time_codes += 1;
    }
    let label = if !title.is_empty() {
        title
    } else if !host(url).is_empty() {
        host(url)
    } else if !username.is_empty() {
        username.to_owned()
    } else {
        "Imported password".to_owned()
    };
    parsed.rows.push(Row {
        line,
        label,
        kind,
        value: SecretText::from(password.to_owned()),
        username: username.to_owned(),
        url: url.to_owned(),
        notes: (!is_blank(notes)).then(|| SecretText::from(notes.to_owned())),
        folder: folder(source, field(columns.folder)),
    });
}

/// Blank as Still's own forms see it (JavaScript's whitespace).
fn is_blank(text: &str) -> bool {
    text.chars().all(is_js_whitespace)
}

/// KeePassXC puts every entry under its root group, "Root" unless renamed:
/// that alone isn't a folder.
fn folder(source: Source, text: &str) -> String {
    let text = js_trim(text);
    if source == Source::KeePassXc {
        if text == "Root" {
            return String::new();
        }
        if let Some(rest) = text.strip_prefix("Root/") {
            return rest.to_owned();
        }
    }
    text.to_owned()
}

/// A website's host, lowercase and without `www.`, for a label: `https://
/// user@www.Example.com:8443/login?x` gives `example.com`. Empty if there's
/// none.
pub fn host(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    let host = if host.starts_with('[') {
        // An IPv6 address: [::1]:8080.
        host.split_inclusive(']').next().unwrap_or(host)
    } else {
        match host.rsplit_once(':') {
            Some((h, port)) if port.chars().all(|c| c.is_ascii_digit()) => h,
            _ => host,
        }
    };
    let host = host.to_lowercase();
    host.strip_prefix("www.")
        .map_or(host.clone(), str::to_owned)
}
