//! Importing a CSV export through the backend: new Lenses in one write, a
//! password's notes as a note of their own, duplicates skipped unless asked
//! for, and nothing changed when the write fails or the vault is locked.

mod common;

use std::sync::Arc;

use common::vault::{FastKeys, Memory};
use serde_json::Value;
use still_core::import::{parse, Parsed};
use still_core::session::SecretText;
use still_core::vault::backend::{Backend, Details, ImportTarget, Imported, VaultError};

const NOW: i64 = 1_791_460_800_000;

fn secret(text: &str) -> SecretText {
    SecretText::from(text.to_owned())
}

fn unlocked() -> (Memory, Backend<Memory, FastKeys>) {
    let disk = Memory::default();
    let mut vault = Backend::<Memory, FastKeys>::new(disk.clone(), Arc::new(|| NOW));
    vault.create(&secret("pw-123456")).unwrap();
    (disk, vault)
}

fn csv(text: &str) -> Parsed {
    parse(text.as_bytes()).unwrap()
}

fn target(name: &str) -> ImportTarget {
    ImportTarget {
        name: name.into(),
        per_folder: false,
        include_duplicates: false,
    }
}

fn lenses(vault: &Backend<Memory, FastKeys>) -> Vec<Value> {
    vault.view().lenses.clone()
}

/// (label, type, username, url) of a Lens's items in the view.
fn items(lens: &Value) -> Vec<(String, String, String, String)> {
    let text = |item: &Value, key: &str| item[key].as_str().unwrap_or("").to_owned();
    lens["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| {
            (
                text(i, "label"),
                text(i, "type"),
                text(i, "username"),
                text(i, "url"),
            )
        })
        .collect()
}

fn s(a: &str, b: &str, c: &str, d: &str) -> (String, String, String, String) {
    (a.into(), b.into(), c.into(), d.into())
}

const BITWARDEN: &str = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n\
    Work,,login,Mail,\"codes 1 2\",,0,https://mail.example,ana,pw 1,\n\
    ,,note,Wi-Fi,SSID home,,0,,,,\n\
    Home,,login,Router,,,0,http://192.168.1.1,admin,pw2,\n\
    Work,,login,Chat,,,0,https://chat.example,ana,pw3,\n";

#[test]
fn imports_into_one_new_lens_at_the_top() {
    let (_, mut vault) = unlocked();
    let old = vault.create_lens("Old").unwrap();
    let parsed = csv(BITWARDEN);
    assert_eq!(
        vault.import_rows(&parsed.rows, &target("Imported from Bitwarden")),
        Ok(Imported {
            lenses: 1,
            secrets: 5
        })
    );
    let lenses = lenses(&vault);
    assert_eq!(lenses.len(), 2);
    assert_eq!(lenses[0]["name"], "Imported from Bitwarden");
    assert_eq!(lenses[0]["itemCount"], 5);
    assert_eq!(lenses[1]["id"], old.as_str());
    assert_eq!(
        items(&lenses[0]),
        [
            s("Mail", "password", "ana", "https://mail.example"),
            s("Mail (notes)", "note", "", ""),
            s("Wi-Fi", "note", "", ""),
            s("Router", "password", "admin", "http://192.168.1.1"),
            s("Chat", "password", "ana", "https://chat.example"),
        ]
    );
    // Every value is stored exactly, and opens.
    let lens = lenses[0]["id"].as_str().unwrap();
    let values: Vec<String> = lenses[0]["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| {
            let value = vault.reveal_item(lens, i["id"].as_str().unwrap()).unwrap();
            value.expose().to_owned()
        })
        .collect();
    assert_eq!(values, ["pw 1", "codes 1 2", "SSID home", "pw2", "pw3"]);
}

#[test]
fn one_lens_per_folder_in_the_order_folders_appear() {
    let (_, mut vault) = unlocked();
    let parsed = csv(BITWARDEN);
    let imported = vault.import_rows(
        &parsed.rows,
        &ImportTarget {
            per_folder: true,
            ..target("Imported from Bitwarden")
        },
    );
    assert_eq!(
        imported,
        Ok(Imported {
            lenses: 3,
            secrets: 5
        })
    );
    let lenses = lenses(&vault);
    let names: Vec<&str> = lenses.iter().map(|l| l["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["Work", "Imported from Bitwarden", "Home"]);
    assert_eq!(items(&lenses[0]).len(), 3);
    assert_eq!(items(&lenses[1]), [s("Wi-Fi", "note", "", "")]);
    // Each new Lens has its own key: they all open after a lock.
    vault.lock();
    vault.unlock(&secret("pw-123456")).unwrap();
    assert_eq!(vault.view().unreadable, 0);
    assert_eq!(vault.view().lenses.len(), 3);
}

#[test]
fn duplicates_are_skipped_unless_asked_for() {
    let (_, mut vault) = unlocked();
    let lens = vault.create_lens("Mine").unwrap();
    vault
        .add_item_with(
            &lens,
            "Mail",
            "password",
            &secret("other"),
            &Details {
                username: Some("ana".into()),
                url: Some("https://mail.example".into()),
            },
        )
        .unwrap();
    let parsed = csv("name,url,username,password\n\
        Mail,https://mail.example,ana,new\n\
        Mail,https://mail.example,bo,x\n\
        Chat,https://chat.example,ana,y\n\
        Chat,https://chat.example,ana,z\n");
    assert_eq!(
        vault.import_duplicates(&parsed.rows),
        Ok(vec![true, false, false, true])
    );
    assert_eq!(
        vault.import_rows(&parsed.rows, &target("A")),
        Ok(Imported {
            lenses: 1,
            secrets: 2
        })
    );
    assert_eq!(
        vault.import_rows(
            &parsed.rows,
            &ImportTarget {
                include_duplicates: true,
                ..target("B")
            }
        ),
        Ok(Imported {
            lenses: 1,
            secrets: 4
        })
    );
}

#[test]
fn nothing_left_to_import_writes_nothing() {
    let (disk, mut vault) = unlocked();
    let lens = vault.create_lens("Mine").unwrap();
    vault
        .add_item(&lens, "Mail", "password", &secret("v"))
        .unwrap();
    let before = disk.0.borrow().data.clone();
    let parsed = csv("name,url,username,password\nMail,,,pw\n");
    assert_eq!(
        vault.import_rows(&parsed.rows, &target("A")),
        Ok(Imported {
            lenses: 0,
            secrets: 0
        })
    );
    assert_eq!(disk.0.borrow().data, before);
}

#[test]
fn a_failed_write_changes_nothing() {
    let (disk, mut vault) = unlocked();
    vault.create_lens("Mine").unwrap();
    let before = (disk.0.borrow().data.clone(), lenses(&vault));
    disk.0.borrow_mut().fail_all = true;
    let parsed = csv(BITWARDEN);
    assert_eq!(
        vault.import_rows(&parsed.rows, &target("A")),
        Err(VaultError::WriteFailed)
    );
    assert_eq!((disk.0.borrow().data.clone(), lenses(&vault)), before);
}

#[test]
fn refused_while_locked_or_without_a_name() {
    let (_, mut vault) = unlocked();
    let parsed = csv(BITWARDEN);
    assert_eq!(
        vault.import_rows(&parsed.rows, &target(" \u{3000} ")),
        Err(VaultError::EmptyName)
    );
    vault.lock();
    assert_eq!(
        vault.import_rows(&parsed.rows, &target("A")),
        Err(VaultError::Locked)
    );
    assert_eq!(
        vault.import_duplicates(&parsed.rows),
        Err(VaultError::Locked)
    );
}

#[test]
fn imports_into_a_v2_vault_and_reopens() {
    let disk = Memory::default();
    disk.0.borrow_mut().creates_v2 = true;
    let mut vault = Backend::<Memory, FastKeys>::new(disk.clone(), Arc::new(|| NOW));
    vault.create(&secret("pw-123456")).unwrap();
    let parsed = csv(BITWARDEN);
    let imported = vault.import_rows(
        &parsed.rows,
        &ImportTarget {
            per_folder: true,
            ..target("Imported")
        },
    );
    assert_eq!(
        imported,
        Ok(Imported {
            lenses: 3,
            secrets: 5
        })
    );
    assert!(
        !disk.0.borrow().data.contains_key("still-lenses"),
        "nothing in v1"
    );
    vault.lock();
    vault.unlock(&secret("pw-123456")).unwrap();
    let lenses = lenses(&vault);
    assert_eq!(lenses.len(), 3);
    let work = lenses[0]["id"].as_str().unwrap();
    let mail = lenses[0]["items"][0]["id"].as_str().unwrap();
    assert_eq!(vault.reveal_item(work, mail).unwrap().expose(), "pw 1");
}

#[test]
fn a_staged_import_waits_for_confirm_and_goes_at_lock() {
    let (disk, mut vault) = unlocked();
    let before = disk.0.borrow().data.clone();
    let preview = vault.import_stage(csv(BITWARDEN)).unwrap();
    assert_eq!(preview.rows.len(), 4);
    assert_eq!(preview.rows[0].label, "Mail");
    assert!(preview.rows[0].has_notes);
    assert!(!preview.rows[0].duplicate);
    // Staging writes nothing, and the preview holds no secret.
    assert_eq!(disk.0.borrow().data, before);
    assert!(!format!("{preview:?}").contains("pw 1"));

    // Lock drops it.
    vault.lock();
    vault.unlock(&secret("pw-123456")).unwrap();
    assert_eq!(
        vault.import_confirm(&target("A")),
        Err(VaultError::NothingChosen)
    );

    // Cancel drops it.
    vault.import_stage(csv(BITWARDEN)).unwrap();
    vault.import_cancel();
    assert_eq!(
        vault.import_confirm(&target("A")),
        Err(VaultError::NothingChosen)
    );

    // A failed write keeps it for another try; a confirmed one is used up.
    vault.import_stage(csv(BITWARDEN)).unwrap();
    disk.0.borrow_mut().fail_all = true;
    assert_eq!(
        vault.import_confirm(&target("A")),
        Err(VaultError::WriteFailed)
    );
    disk.0.borrow_mut().fail_all = false;
    assert_eq!(
        vault.import_confirm(&target("A")),
        Ok(Imported {
            lenses: 1,
            secrets: 5
        })
    );
    assert_eq!(
        vault.import_confirm(&target("A")),
        Err(VaultError::NothingChosen)
    );
    vault.lock();
    assert!(vault.import_stage(csv(BITWARDEN)).is_err());
}
