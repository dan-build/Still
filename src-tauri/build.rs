// The app's own commands. Declaring them makes Tauri refuse any command a
// capability doesn't allow; capabilities/default.json allows exactly these,
// for the main window only. Keep in step with commands::ALL.
const COMMANDS: &[&str] = &[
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

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
