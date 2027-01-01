//! The commands the webview may call (see capabilities/default.json). Each
//! is a thin wrapper over vault.rs. Passwords and values arriving here are
//! wrapped in SecretText at once, so they're zeroed when dropped. Every
//! command counts as activity for auto-lock.

use std::sync::Arc;
use std::time::Instant;

use serde::Serialize;
use serde_json::{json, Value};
use still_core::generate::{self, Options};
use still_core::session::{SecretText, Unlocked};
use still_core::vault::backend::{
    Details, ImportTarget, Notice, Preview, Status, Strength, UnlockFailure,
};
use still_core::vault::backup;
use tauri::{AppHandle, Manager, State};

use crate::autolock::AutoLock;
use crate::clipboard::ClipboardGuard;
use crate::startup;
use crate::store::{AppStore, FileCheck, Values};
use crate::vault::{
    self, state, ChosenBackup, ChosenCsv, CommandError, ImportSource, PendingRestore, Revealed,
    Vault,
};

/// Every command, as named in build.rs and the capability.
#[cfg(test)]
pub const ALL: [&str; 37] = [
    "vault_create",
    "vault_unlock",
    "vault_lock",
    "vault_touch",
    "item_copy",
    "item_copy_field",
    "startup_open",
    "startup_use_old_copy",
    "startup_open_old_format",
    "startup_restore_v1",
    "startup_open_replaced",
    "vault_state",
    "vault_set_aside",
    "vault_change_password",
    "lens_create",
    "lens_rename",
    "lens_forget",
    "lens_restore",
    "lens_delete",
    "item_add",
    "item_update",
    "item_delete",
    "item_restore",
    "backup_save",
    "restore_choose",
    "restore_check",
    "restore_confirm",
    "kept_list",
    "kept_trash",
    "item_reveal",
    "password_generate",
    "passphrase_generate",
    "password_strength",
    "import_choose",
    "import_confirm",
    "import_cancel",
    "import_trash_source",
];

/// Creates a vault and unlocks it. Argon2id runs twice (the new key is
/// checked before it's stored), outside the backend's lock.
#[tauri::command]
pub async fn vault_create(
    vault: State<'_, Vault>,
    autolock: State<'_, AutoLock>,
    password: String,
) -> Result<Value, CommandError> {
    check_new_password(&password)?;
    let password = SecretText::from(password);
    let plan = vault.backend().prepare_create()?;
    let (plan, created) = tauri::async_runtime::spawn_blocking(move || {
        let created = plan.create::<Unlocked>(&password);
        (plan, created)
    })
    .await
    .map_err(|_| CommandError("failed"))?;
    // Activity first, so the watcher never sees a new session as idle.
    autolock.touch(Instant::now());
    let mut backend = vault.backend();
    backend.finish_create(plan, created)?;
    Ok(state(&backend))
}

/// Changes the master password, given the current one, the new one (the
/// same rules as creating a vault) and whether to use stronger Argon2id
/// settings. Argon2id runs three times, outside the backend's lock; a Lock
/// or a save meanwhile wins. Returns {state, olderCopies}: the kept copies
/// that may still open with the old password.
#[tauri::command]
pub async fn vault_change_password(
    vault: State<'_, Vault>,
    autolock: State<'_, AutoLock>,
    current: String,
    new: String,
    stronger: bool,
) -> Result<Value, CommandError> {
    check_new_password(&new)?;
    let current = SecretText::from(current);
    let new = SecretText::from(new);
    let strength = if stronger {
        Strength::Stronger
    } else {
        Strength::Standard
    };
    let plan = vault.backend().prepare_change_password()?;
    let (plan, changed) = tauri::async_runtime::spawn_blocking(move || {
        let changed = plan.change::<Unlocked>(&current, &new, strength);
        (plan, changed)
    })
    .await
    .map_err(|_| CommandError("failed"))?;
    autolock.touch(Instant::now());
    let mut backend = vault.backend();
    let kept = backend.finish_change_password(plan, changed)?;
    Ok(json!({ "state": state(&backend), "olderCopies": kept }))
}

/// Unlocks the vault: {ok: true, state} or {ok: false, reason, canRestore?}. Argon2id
/// runs outside the backend's lock; a Lock meanwhile wins. A vault file that
/// isn't the one Still saved last is refused first (`file-replaced`): Still
/// can sit locked for days, and the page then asks as at start-up.
#[tauri::command]
pub async fn vault_unlock(
    vault: State<'_, Vault>,
    store: State<'_, Arc<AppStore>>,
    autolock: State<'_, AutoLock>,
    password: String,
) -> Result<Value, CommandError> {
    let password = SecretText::from(password);
    if !store.already_open && matches!(store.store().check_file(), FileCheck::Replaced { .. }) {
        return Ok(json!({ "ok": false, "reason": "file-replaced" }));
    }
    // Damaged data may come with a kept copy to put back (startup_restore_v1).
    let failed = |reason: UnlockFailure| {
        let mut result = json!({ "ok": false, "reason": reason.code() });
        if reason == UnlockFailure::UnreadableData {
            result["canRestore"] = json!(store.store().restore_source().is_some());
        }
        result
    };
    let plan = match vault.backend().prepare_unlock() {
        Ok(plan) => plan,
        Err(reason) => return Ok(failed(reason)),
    };
    let (plan, opened) = tauri::async_runtime::spawn_blocking(move || {
        let opened = plan.open::<Unlocked>(&password);
        (plan, opened)
    })
    .await
    .map_err(|_| CommandError("failed"))?;
    autolock.touch(Instant::now());
    let mut backend = vault.backend();
    Ok(match backend.finish_unlock(plan, opened) {
        Ok(()) => {
            let mut unlocked = json!({ "ok": true, "state": state(&backend) });
            // The first unlock after updating converts the vault to v2 (the
            // store records it, so an old v1 copy put back later asks first).
            match backend.take_notice() {
                Some(Notice::Upgraded { kept }) => {
                    unlocked["notice"] = json!("upgraded");
                    unlocked["kept"] = json!(kept);
                }
                Some(Notice::UpgradeFailed) => unlocked["notice"] = json!("upgrade-failed"),
                None => {}
            }
            unlocked
        }
        Err(reason) => failed(reason),
    })
}

/// Locks at once, or as soon as a change under way has finished.
#[tauri::command]
pub fn vault_lock(vault: State<'_, Vault>, clipboard: State<'_, ClipboardGuard>) {
    vault.backend().lock();
    clipboard.clear_now();
}

/// The UI reports activity (clicks, typing, scrolling), at most every few seconds.
#[tauri::command]
pub fn vault_touch(autolock: State<'_, AutoLock>) {
    autolock.touch(Instant::now());
}

/// Puts a secret's value straight onto the clipboard; it never goes to the
/// webview. It's cleared after 30 seconds (see clipboard.rs).
#[tauri::command]
pub fn item_copy(
    vault: State<'_, Vault>,
    clipboard: State<'_, ClipboardGuard>,
    autolock: State<'_, AutoLock>,
    lens_id: String,
    item_id: String,
) -> Result<(), CommandError> {
    autolock.touch(Instant::now());
    let value = vault.backend().reveal_item(&lens_id, &item_id)?;
    clipboard
        .copy(&value, Instant::now())
        .map_err(|_| CommandError("failed"))
}

/// Puts a password's username or website (`field`: "username" or "url")
/// on the clipboard, cleared after 30 seconds like a copied value.
#[tauri::command]
pub fn item_copy_field(
    vault: State<'_, Vault>,
    clipboard: State<'_, ClipboardGuard>,
    autolock: State<'_, AutoLock>,
    lens_id: String,
    item_id: String,
    field: String,
) -> Result<(), CommandError> {
    autolock.touch(Instant::now());
    let text = vault.backend().item_field(&lens_id, &item_id, &field)?;
    clipboard
        .copy(&text, Instant::now())
        .map_err(|_| CommandError("failed"))
}

// ---- start-up ----------------------------------------------------------------

/// Opens the vault file, or moves an older version's vault into it once (see
/// startup.rs). The page sends what it found in localStorage: the values an
/// older version kept, and the two markers versions up to 0.8 kept there
/// (taken into the record once). It gets back {kind, notice?, movedAt?, ...}.
#[tauri::command]
pub fn startup_open(
    vault: State<'_, Vault>,
    store: State<'_, Arc<AppStore>>,
    legacy: Values,
    marker: Option<String>,
    converted: Option<String>,
) -> Value {
    let startup = startup::open(
        &store,
        legacy,
        marker.as_deref(),
        converted.as_deref(),
        now_ms(),
    );
    // An old-format file in a converted vault's place is never converted
    // unless the user says so; Rust holds to that whatever the page does.
    if matches!(startup, startup::Startup::OldFormat { .. }) {
        vault.backend().set_convert_v1(false);
    }
    startup.to_json()
}

/// The user's choice when the vault file is in the old format although the
/// vault was converted: open it as it is, or open and upgrade it (sealing
/// this copy, whatever it holds, into v2: their decision).
#[tauri::command]
pub fn startup_open_old_format(vault: State<'_, Vault>, upgrade: bool) -> Value {
    vault.backend().set_convert_v1(upgrade);
    json!({ "kind": "ready" })
}

/// The user's choice when the vault file can't be opened: put back the
/// newest copy Still kept (the unreadable file is kept too).
#[tauri::command]
pub fn startup_restore_v1(store: State<'_, Arc<AppStore>>) -> Value {
    startup::restore_kept(&store).to_json()
}

/// The user's choice when the vault file isn't the one Still saved last (an
/// older copy put back, say): open it, making it the vault from now on.
#[tauri::command]
pub fn startup_open_replaced(store: State<'_, Arc<AppStore>>) -> Value {
    startup::accept_replaced(&store).to_json()
}

/// The user's choice when the moved vault file has gone: bring back the
/// older copy from localStorage.
#[tauri::command]
pub fn startup_use_old_copy(store: State<'_, Arc<AppStore>>, legacy: Values) -> Value {
    startup::move_old_copy(&store, legacy, now_ms()).to_json()
}

fn now_ms() -> i64 {
    (still_core::vault::backend::system_clock())()
}

// ---- the vault backend's commands --------------------------------------------
//
// Each returns the vault's state ({status, view}) after it ran, or a code.
// The page names Lenses and secrets by id; values arrive only to be saved.

/// The status and the view, as they are now.
#[tauri::command]
pub fn vault_state(vault: State<'_, Vault>) -> Value {
    state(&vault.backend())
}

/// Copies every stored vault value under a new name, then removes the
/// originals, so a new vault can be created. Returns the prefix used.
///
/// Only for vault data that can't be opened (the recovery screen): a vault
/// with its key and salt is never moved aside.
#[tauri::command]
pub fn vault_set_aside(vault: State<'_, Vault>) -> Result<String, CommandError> {
    let mut backend = vault.backend();
    if backend.status() != Status::Orphaned {
        return Err(CommandError("not-orphaned"));
    }
    Ok(backend.set_aside()?)
}

/// The page's input, checked before it reaches the backend: the UI never
/// sends a blank name or label, or a type it doesn't know.
fn check_name(name: &str, error: &'static str) -> Result<(), CommandError> {
    if name.chars().all(still_core::crypto::is_js_whitespace) {
        Err(CommandError(error))
    } else {
        Ok(())
    }
}

/// The page's rules for a new master password, kept in Rust too: at least 8
/// characters, counted as JavaScript counts them (UTF-16 code units), and not
/// only spaces (JavaScript's whitespace).
fn check_new_password(password: &str) -> Result<(), CommandError> {
    if password.chars().all(still_core::crypto::is_js_whitespace) {
        Err(CommandError("password-blank"))
    } else if password.encode_utf16().count() < 8 {
        Err(CommandError("password-too-short"))
    } else {
        Ok(())
    }
}

fn check_type(item_type: &str) -> Result<(), CommandError> {
    if ["password", "key", "note"].contains(&item_type) {
        Ok(())
    } else {
        Err(CommandError("unknown-type"))
    }
}

/// Runs a change to the vault and returns the new state.
fn change(
    vault: &Vault,
    autolock: &AutoLock,
    run: impl FnOnce(&mut vault::AppBackend) -> Result<(), still_core::vault::backend::VaultError>,
) -> Result<Value, CommandError> {
    autolock.touch(Instant::now());
    let mut backend = vault.backend();
    run(&mut backend)?;
    Ok(state(&backend))
}

#[tauri::command]
pub fn lens_create(
    vault: State<'_, Vault>,
    autolock: State<'_, AutoLock>,
    name: String,
) -> Result<Value, CommandError> {
    autolock.touch(Instant::now());
    check_name(&name, "empty-name")?;
    let mut backend = vault.backend();
    let id = backend.create_lens(&name)?;
    Ok(json!({ "id": id, "state": state(&backend) }))
}

#[tauri::command]
pub fn lens_rename(
    vault: State<'_, Vault>,
    autolock: State<'_, AutoLock>,
    lens_id: String,
    name: String,
) -> Result<Value, CommandError> {
    change(&vault, &autolock, |b| b.rename_lens(&lens_id, &name))
}

#[tauri::command]
pub fn lens_forget(
    vault: State<'_, Vault>,
    autolock: State<'_, AutoLock>,
    lens_id: String,
) -> Result<Value, CommandError> {
    change(&vault, &autolock, |b| b.forget_lens(&lens_id))
}

#[tauri::command]
pub fn lens_restore(
    vault: State<'_, Vault>,
    autolock: State<'_, AutoLock>,
    lens_id: String,
) -> Result<Value, CommandError> {
    change(&vault, &autolock, |b| b.restore_lens(&lens_id))
}

#[tauri::command]
pub fn lens_delete(
    vault: State<'_, Vault>,
    autolock: State<'_, AutoLock>,
    lens_id: String,
) -> Result<Value, CommandError> {
    change(&vault, &autolock, |b| b.delete_lens_forever(&lens_id))
}

#[tauri::command]
pub fn item_add(
    vault: State<'_, Vault>,
    autolock: State<'_, AutoLock>,
    lens_id: String,
    label: String,
    item_type: String,
    value: String,
    details: ItemDetails,
) -> Result<Value, CommandError> {
    let value = SecretText::from(value);
    check_name(&label, "empty-label")?;
    check_type(&item_type)?;
    let details = details.into();
    change(&vault, &autolock, |b| {
        b.add_item_with(&lens_id, &label, &item_type, &value, &details)
    })
}

/// A password's username and website as the page sends them, with every
/// add and edit. Blank (or on a secret that isn't a password) means none.
#[derive(serde::Deserialize, Debug, Clone, Default)]
#[serde(deny_unknown_fields)]
pub struct ItemDetails {
    username: Option<String>,
    url: Option<String>,
}

impl From<ItemDetails> for Details {
    fn from(details: ItemDetails) -> Self {
        Self {
            username: details.username,
            url: details.url,
        }
    }
}

/// Without a value, the stored one is kept as it is. The username and
/// website are set as sent.
#[tauri::command]
// Two of the eight are Tauri's State, filled in by Tauri; the page sends six.
#[allow(clippy::too_many_arguments)]
pub fn item_update(
    vault: State<'_, Vault>,
    autolock: State<'_, AutoLock>,
    lens_id: String,
    item_id: String,
    label: String,
    item_type: String,
    value: Option<String>,
    details: ItemDetails,
) -> Result<Value, CommandError> {
    let value = value.map(SecretText::from);
    check_type(&item_type)?;
    let details = details.into();
    change(&vault, &autolock, |b| {
        b.update_item_with(
            &lens_id,
            &item_id,
            &label,
            &item_type,
            value.as_ref(),
            Some(&details),
        )
    })
}

#[tauri::command]
pub fn item_delete(
    vault: State<'_, Vault>,
    autolock: State<'_, AutoLock>,
    lens_id: String,
    item_id: String,
) -> Result<Value, CommandError> {
    change(&vault, &autolock, |b| b.delete_item(&lens_id, &item_id))
}

/// Puts back the secret deleted last (Undo), within 30 seconds of the delete.
#[tauri::command]
pub fn item_restore(
    vault: State<'_, Vault>,
    autolock: State<'_, AutoLock>,
    lens_id: String,
    item_id: String,
) -> Result<Value, CommandError> {
    change(&vault, &autolock, |b| b.restore_item(&lens_id, &item_id))
}

/// The one command that sends a value to the page, to show it.
#[tauri::command]
pub fn item_reveal(
    vault: State<'_, Vault>,
    autolock: State<'_, AutoLock>,
    lens_id: String,
    item_id: String,
) -> Result<Revealed, CommandError> {
    autolock.touch(Instant::now());
    Ok(Revealed(vault.backend().reveal_item(&lens_id, &item_id)?))
}

/// A new password, on its way to the Add or Edit secret dialog.
#[derive(Serialize)]
pub struct GeneratedPassword {
    value: Revealed,
    bits: u32,
}

/// A new random password (still-core's `generate`, from libsodium) and its
/// strength in bits. Only while unlocked, where the dialogs are; counts as
/// activity. Codes: locked, bad-length, no-characters.
#[tauri::command]
pub fn password_generate(
    vault: State<'_, Vault>,
    autolock: State<'_, AutoLock>,
    options: GenerateOptions,
) -> Result<GeneratedPassword, CommandError> {
    if vault.backend().status() != Status::Unlocked {
        return Err(CommandError("locked"));
    }
    autolock.touch(Instant::now());
    generate_password(options)
}

/// The generator's options as the page sends them.
#[derive(serde::Deserialize, Debug, Clone, Copy)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GenerateOptions {
    length: usize,
    lower: bool,
    upper: bool,
    digits: bool,
    symbols: bool,
    avoid_look_alikes: bool,
}

fn generate_password(options: GenerateOptions) -> Result<GeneratedPassword, CommandError> {
    let generated = generate::generate(&Options {
        length: options.length,
        lower: options.lower,
        upper: options.upper,
        digits: options.digits,
        symbols: options.symbols,
        avoid_look_alikes: options.avoid_look_alikes,
    })
    .map_err(|e| CommandError(e.code()))?;
    Ok(GeneratedPassword {
        value: Revealed(generated.value),
        bits: generated.bits,
    })
}

/// A passphrase for the master password: `words` words (4 to 8) from the
/// EFF's long list, joined with hyphens, and its strength in bits. Offered
/// on the create-password screen too, before any vault exists, so it needs
/// no unlocked vault. Code: bad-word-count.
#[tauri::command]
pub fn passphrase_generate(words: usize) -> Result<GeneratedPassword, CommandError> {
    let generated = generate::generate_passphrase(words).map_err(|e| CommandError(e.code()))?;
    Ok(GeneratedPassword {
        value: Revealed(generated.value),
        bits: generated.bits,
    })
}

/// How strong a master password typed by hand is (zxcvbn): {score 0 to 4,
/// warning, suggestions}. Advice for the create- and change-password
/// screens; it never decides what's accepted.
#[tauri::command]
pub fn password_strength(password: String) -> Value {
    let strength = still_core::strength::estimate(&SecretText::from(password));
    json!({
        "score": strength.score,
        "warning": strength.warning,
        "suggestions": strength.suggestions,
    })
}

// ---- backups ------------------------------------------------------------------

/// The largest file Still reads as a backup (a vault is a few KiB per Lens).
const BACKUP_MAX_BYTES: u64 = 64 << 20;

/// The native dialogs' parent: Still's window, so they open as its sheets.
fn dialog(app: &AppHandle) -> rfd::AsyncFileDialog {
    let dialog = rfd::AsyncFileDialog::new().add_filter("Still vault", &["json"]);
    match app.get_webview_window("main") {
        Some(window) => dialog.set_parent(&window),
        None => dialog,
    }
}

/// Saves a backup of the unlocked vault where the user chooses: the vault
/// file itself, already encrypted. Returns {saved: file name} or {saved:
/// null} when the dialog was cancelled.
#[tauri::command]
pub async fn backup_save(
    app: AppHandle,
    vault: State<'_, Vault>,
    store: State<'_, Arc<AppStore>>,
    autolock: State<'_, AutoLock>,
) -> Result<Value, CommandError> {
    let file = vault.backend().backup_file()?;
    let today = &still_core::vault::time::to_iso(now_ms())[..10];
    let chosen = dialog(&app)
        .set_file_name(format!("Still backup {today}.json"))
        .save_file()
        .await;
    autolock.touch(Instant::now());
    let Some(chosen) = chosen else {
        return Ok(json!({ "saved": null }));
    };
    store
        .store()
        .write_backup(&file, chosen.path())
        .map_err(|_| CommandError("write-failed"))?;
    Ok(json!({ "saved": chosen.file_name() }))
}

/// Whether a backup may replace the vault now: while it's unlocked, or when
/// there's no vault that could be unlocked (none, orphaned data, or a file
/// that can't be read). A locked vault must be unlocked first, unless its
/// file isn't the one Still saved last (an older copy put back, which may
/// not open with the current password); that file is kept too.
fn may_restore(vault: &Vault, store: &AppStore) -> Result<(), CommandError> {
    let backend = vault.backend();
    match backend.status() {
        Status::Unlocked | Status::Empty | Status::Orphaned | Status::Unreadable => Ok(()),
        Status::Locked
            if !store.already_open
                && matches!(store.store().check_file(), FileCheck::Replaced { .. }) =>
        {
            Ok(())
        }
        Status::Locked => Err(CommandError("unlock-first")),
    }
}

/// Chooses a backup to restore: a native open dialog, then the file is read
/// as a v2 vault (nothing is replaced yet). Returns {name, modifiedAt} or
/// {name: null} when the dialog was cancelled.
#[tauri::command]
pub async fn restore_choose(
    app: AppHandle,
    vault: State<'_, Vault>,
    store: State<'_, Arc<AppStore>>,
    pending: State<'_, PendingRestore>,
) -> Result<Value, CommandError> {
    may_restore(&vault, &store)?;
    let Some(chosen) = dialog(&app).pick_file().await else {
        return Ok(json!({ "name": null }));
    };
    let path = chosen.path();
    let meta = std::fs::metadata(path).map_err(|_| CommandError("not-a-vault"))?;
    if meta.len() > BACKUP_MAX_BYTES {
        return Err(CommandError("not-a-vault"));
    }
    let text = std::fs::read_to_string(path).map_err(|_| CommandError("not-a-vault"))?;
    let file = backup::parse(&text).map_err(|e| CommandError(e.code()))?;
    *pending.get() = Some(ChosenBackup {
        file,
        checked: false,
    });
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .and_then(|d| i64::try_from(d.as_millis()).ok());
    Ok(json!({ "name": chosen.file_name(), "modifiedAt": modified }))
}

/// Opens the chosen backup with its password (Argon2id with its own
/// settings, outside any lock) and returns what it holds: {lenses,
/// secrets, archived}.
#[tauri::command]
pub async fn restore_check(
    pending: State<'_, PendingRestore>,
    password: String,
) -> Result<Value, CommandError> {
    let file = pending
        .get()
        .as_ref()
        .map(|chosen| chosen.file.clone())
        .ok_or(CommandError("nothing-chosen"))?;
    let password = SecretText::from(password);
    let checked = file.clone();
    let summary = tauri::async_runtime::spawn_blocking(move || {
        backup::check::<Unlocked>(&checked, &password)
    })
    .await
    .map_err(|_| CommandError("failed"))?
    .map_err(|e| CommandError(e.code()))?;
    // Mark it checked only if it is still the backup chosen.
    if let Some(chosen) = pending.get().as_mut().filter(|c| c.file == file) {
        chosen.checked = true;
    }
    Ok(
        json!({ "lenses": summary.lenses, "secrets": summary.secrets, "archived": summary.archived }),
    )
}

/// Replaces the vault with the checked backup, keeping the current vault
/// file (and its backup) first, and locks: the restored vault opens with
/// the backup's password. Returns {kept}: the replaced vault's name, if any.
#[tauri::command]
pub fn restore_confirm(
    vault: State<'_, Vault>,
    store: State<'_, Arc<AppStore>>,
    pending: State<'_, PendingRestore>,
    clipboard: State<'_, ClipboardGuard>,
) -> Result<Value, CommandError> {
    may_restore(&vault, &store)?;
    let mut chosen = pending.get();
    let file = match chosen.as_ref() {
        Some(c) if c.checked => c.file.clone(),
        Some(_) => return Err(CommandError("not-checked")),
        None => return Err(CommandError("nothing-chosen")),
    };
    let mut backend = vault.backend();
    backend.lock();
    clipboard.clear_now();
    let kept = store
        .store()
        .restore_backup(&file)
        .map_err(|_| CommandError("write-failed"))?;
    *chosen = None;
    Ok(json!({ "kept": kept }))
}

/// The copies Still kept next to the vault, while it's unlocked:
/// [{name, modifiedAt, size}].
#[tauri::command]
pub fn kept_list(
    vault: State<'_, Vault>,
    store: State<'_, Arc<AppStore>>,
) -> Result<Value, CommandError> {
    if !vault.backend().is_unlocked() {
        return Err(CommandError("locked"));
    }
    let kept: Vec<Value> = store
        .store()
        .kept_details()
        .into_iter()
        .map(|(name, modified, size)| json!({ "name": name, "modifiedAt": modified, "size": size }))
        .collect();
    Ok(Value::Array(kept))
}

/// Moves one kept copy to the Trash, while the vault is unlocked, and
/// returns the list that's left.
#[tauri::command]
pub fn kept_trash(
    vault: State<'_, Vault>,
    store: State<'_, Arc<AppStore>>,
    name: String,
) -> Result<Value, CommandError> {
    if !vault.backend().is_unlocked() {
        return Err(CommandError("locked"));
    }
    store
        .store()
        .trash_kept(&name)
        .map_err(|_| CommandError("trash-failed"))?;
    kept_list(vault, store)
}

// ---- import ------------------------------------------------------------------

/// The preview the page shows: no password or note text.
fn preview_json(preview: &Preview) -> Value {
    json!({
        "source": preview.source.code(),
        "rows": preview.rows.iter().map(|row| json!({
            "label": row.label,
            "type": row.kind.code(),
            "username": row.username,
            "url": row.url,
            "folder": row.folder,
            "hasNotes": row.has_notes,
            "duplicate": row.duplicate,
        })).collect::<Vec<_>>(),
        "skipped": preview.skipped.iter().map(|skip| json!({
            "line": skip.line,
            "label": skip.label,
            "reason": skip.reason.code(),
        })).collect::<Vec<_>>(),
        "oneTimeCodes": preview.one_time_codes,
    })
}

/// Chooses a CSV export to import, while unlocked: a native open dialog,
/// then Rust reads and parses it, wipes the bytes it read, and keeps the
/// rows with the session until they're confirmed. Returns {name, preview}
/// or {name: null} when the dialog was cancelled.
#[tauri::command]
pub async fn import_choose(
    app: AppHandle,
    vault: State<'_, Vault>,
    source: State<'_, ImportSource>,
    autolock: State<'_, AutoLock>,
) -> Result<Value, CommandError> {
    if !vault.backend().is_unlocked() {
        return Err(CommandError("locked"));
    }
    let mut dialog = rfd::AsyncFileDialog::new().add_filter("CSV file", &["csv"]);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    let chosen = dialog.pick_file().await;
    autolock.touch(Instant::now());
    let Some(chosen) = chosen else {
        return Ok(json!({ "name": null }));
    };
    let path = chosen.path();
    let size = std::fs::metadata(path)
        .map_err(|_| CommandError("read-failed"))?
        .len();
    if size > still_core::import::FILE_MAX as u64 {
        return Err(CommandError("too-large"));
    }
    let mut bytes = std::fs::read(path).map_err(|_| CommandError("read-failed"))?;
    let parsed = still_core::import::parse(&bytes);
    still_core::sodium::memzero(&mut bytes);
    let parsed = parsed.map_err(|e| CommandError(e.code()))?;
    let preview = vault.backend().import_stage(parsed)?;
    *source.get() = Some(ChosenCsv {
        path: path.to_owned(),
        imported: false,
    });
    Ok(json!({ "name": chosen.file_name(), "preview": preview_json(&preview) }))
}

/// Imports the chosen export's rows: into one new Lens called `name`, or
/// with `per_folder` one per folder (rows without one go in `name`).
/// Duplicates are left out unless `include_duplicates`. Returns {lenses,
/// secrets, state}.
#[tauri::command]
pub fn import_confirm(
    vault: State<'_, Vault>,
    source: State<'_, ImportSource>,
    autolock: State<'_, AutoLock>,
    name: String,
    per_folder: bool,
    include_duplicates: bool,
) -> Result<Value, CommandError> {
    autolock.touch(Instant::now());
    check_name(&name, "empty-name")?;
    let mut backend = vault.backend();
    let imported = backend.import_confirm(&ImportTarget {
        name,
        per_folder,
        include_duplicates,
    })?;
    if let Some(chosen) = source.get().as_mut() {
        chosen.imported = true;
    }
    Ok(json!({
        "lenses": imported.lenses,
        "secrets": imported.secrets,
        "state": state(&backend),
    }))
}

/// Drops the chosen export without importing it.
#[tauri::command]
pub fn import_cancel(vault: State<'_, Vault>, source: State<'_, ImportSource>) {
    vault.backend().import_cancel();
    *source.get() = None;
}

/// Moves the imported CSV file to the Trash: it holds every password in
/// plain text. Only after its rows were imported.
#[tauri::command]
pub fn import_trash_source(
    source: State<'_, ImportSource>,
    autolock: State<'_, AutoLock>,
) -> Result<(), CommandError> {
    autolock.touch(Instant::now());
    let mut chosen = source.get();
    let path = match chosen.as_ref() {
        Some(c) if c.imported => c.path.clone(),
        _ => return Err(CommandError("nothing-chosen")),
    };
    crate::store::move_to_trash(&path).map_err(|_| CommandError("trash-failed"))?;
    *chosen = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // A backup never replaces a locked vault, unless its file isn't the one
    // Still saved last: an older copy put back may not open with the
    // current password, and restoring keeps it too.
    #[test]
    fn restores_over_a_locked_vault_only_when_its_file_was_replaced() {
        let mut id = [0u8; 8];
        still_core::sodium::random_bytes(&mut id);
        let hex: String = id.iter().map(|b| format!("{b:02x}")).collect();
        let dir = std::env::temp_dir().join(format!("still-commands-test-{hex}"));
        let store = Arc::new(AppStore::open(dir.clone()));
        let values: Values =
            serde_json::from_str(include_str!("../../fixtures/vault-v1-real/vault.json")).unwrap();
        store.store().set_record(&Default::default()).unwrap();
        store.store().import_legacy(values).unwrap();
        let vault = Vault::new(vault::FileStorage(store.clone()));
        assert_eq!(vault.backend().status(), Status::Locked);
        assert_eq!(
            may_restore(&vault, &store),
            Err(CommandError("unlock-first"))
        );

        // Another copy of the same vault in its place (one value differs).
        let file = dir.join("vault.json");
        let older = std::fs::read_to_string(&file).unwrap().replace(
            "\"still-has-pin\": \"false\"",
            "\"still-has-pin\": \"true\"",
        );
        std::fs::write(&file, older).unwrap();
        assert_eq!(vault.backend().status(), Status::Locked);
        assert_eq!(may_restore(&vault, &store), Ok(()));

        drop(vault);
        drop(store);
        let _ = std::fs::remove_dir_all(dir);
    }

    // What the page gets: {value, bits}, the options as it names them, and
    // a code for options the generator can't follow.
    #[test]
    fn sends_a_generated_password_and_refuses_bad_options() {
        let options: GenerateOptions = serde_json::from_value(json!({
            "length": 12, "lower": true, "upper": false, "digits": true,
            "symbols": false, "avoidLookAlikes": true
        }))
        .unwrap();
        let sent = serde_json::to_value(generate_password(options).unwrap()).unwrap();
        let value = sent["value"].as_str().unwrap();
        assert_eq!(value.len(), 12);
        assert!(value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()));
        assert_eq!(sent["bits"], 59); // 12 × log2(24 + 8) = 60, less the rule: 59.95

        let too_short = GenerateOptions {
            length: 4,
            ..options
        };
        assert_eq!(
            generate_password(too_short).err(),
            Some(CommandError("bad-length"))
        );
        let nothing = GenerateOptions {
            lower: false,
            digits: false,
            ..options
        };
        assert_eq!(
            generate_password(nothing).err(),
            Some(CommandError("no-characters"))
        );
        // A field it doesn't know is refused, not ignored.
        assert!(serde_json::from_value::<GenerateOptions>(json!({
            "length": 12, "lower": true, "upper": false, "digits": true,
            "symbols": false, "avoidLookAlikes": true, "extra": 1
        }))
        .is_err());
    }

    #[test]
    fn sends_a_passphrase_and_a_strength_as_the_page_reads_them() {
        let sent = serde_json::to_value(passphrase_generate(5).unwrap()).unwrap();
        assert_eq!(sent["value"].as_str().unwrap().split('-').count(), 5);
        assert_eq!(sent["bits"], 64);
        assert_eq!(
            passphrase_generate(3).err(),
            Some(CommandError("bad-word-count"))
        );

        let weak = password_strength("password".into());
        assert_eq!(weak["score"], 0);
        assert!(weak["warning"].is_string());
        assert!(weak["suggestions"].is_array());
        let strong = password_strength("velvet-orbit-candle-harbor-mosaic".into());
        assert_eq!(strong["score"], 4);
        assert_eq!(strong["warning"], Value::Null);
    }

    // The UI never sends these; a page that does gets a code, not a change.
    #[test]
    fn refuses_blank_names_and_unknown_types_from_the_page() {
        assert_eq!(check_name("Work", "empty-name"), Ok(()));
        for blank in ["", "   ", "\u{FEFF}\u{3000}", "\n\t"] {
            assert_eq!(
                check_name(blank, "empty-name"),
                Err(CommandError("empty-name"))
            );
        }
        for known in ["password", "key", "note"] {
            assert_eq!(check_type(known), Ok(()));
        }
        for unknown in ["", "card", "Password", "note "] {
            assert_eq!(check_type(unknown), Err(CommandError("unknown-type")));
        }
    }

    // The create-password screen already stops these; Rust holds to the
    // same rules whatever the page sends.
    #[test]
    fn refuses_a_new_master_password_the_page_would_refuse() {
        for blank in [
            "",
            "        ",
            "\u{3000}\u{3000}\u{3000}\u{3000}\u{3000}\u{3000}\u{3000}\u{3000}",
        ] {
            assert_eq!(
                check_new_password(blank),
                Err(CommandError("password-blank"))
            );
        }
        for short in ["a", "seven77", " short "] {
            assert_eq!(
                check_new_password(short),
                Err(CommandError("password-too-short"))
            );
        }
        // Counted in UTF-16 code units, as the page's password.length does:
        // four emoji are eight units.
        assert_eq!(check_new_password("🔐🔐🔐🔐"), Ok(()));
        assert_eq!(
            check_new_password("🔐🔐🔐"),
            Err(CommandError("password-too-short"))
        );
        assert_eq!(check_new_password("eight888"), Ok(()));
        assert_eq!(check_new_password("  spaced out  "), Ok(()));
    }
}
