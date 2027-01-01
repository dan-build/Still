// The vault, kept in Rust (crates/still-core/src/vault, behind the commands in
// src-tauri/src/commands.rs). The page names Lenses and secrets by id and gets
// the vault's status and view back after every change; keys and encrypted
// values never reach it. A secret's value crosses only to be saved, or when
// the user reveals it. This is the only code that calls the vault commands.

import { invoke } from '@tauri-apps/api/core'
import type {
  BackupSummary,
  GeneratedPassword,
  GeneratorOptions,
  ImportPreview,
  ItemEdit,
  KeptCopy,
  NewItem,
  PasswordStrength,
  UnlockResult,
  VaultState,
} from '@/features/vault/model/types'

/**
 * A refused command, by code: locked, vault-exists, password-too-short,
 * password-blank, needs-upgrade, unknown-lens, unknown-item, empty-label, empty-name,
 * empty-value, write-failed, storage-failed, crypto-<code>, or failed
 * (anything else).
 */
export class VaultApiError extends Error {
  constructor(readonly code: string) {
    super(code)
  }
}

export interface VaultApi {
  state(): Promise<VaultState>
  /** Refuses while vault data is stored, orphaned or not, so nothing is ever buried. */
  create(password: string): Promise<VaultState>
  unlock(password: string): Promise<UnlockResult>
  /** Locks at once (or once a change under way is saved), and clears a copied secret. */
  lock(): Promise<void>
  /**
   * Keeps a copy of every stored vault value under a new name, then removes
   * the originals, so a new vault can be created. Nothing is deleted.
   */
  setAside(): Promise<string>
  /**
   * Changes the master password (Argon2id runs three times, a few seconds).
   * `olderCopies` names kept copies that may still open with the old one.
   */
  changePassword(current: string, next: string, stronger: boolean): Promise<{ state: VaultState; olderCopies: string[] }>
  /** Saves a backup where the user chooses (a native dialog); `saved` is null if cancelled. */
  backupSave(): Promise<{ saved: string | null }>
  /** Chooses a backup to restore (a native dialog); `name` is null if cancelled. Nothing changes yet. */
  restoreChoose(): Promise<{ name: string | null; modifiedAt?: number | null }>
  /** Opens the chosen backup with its own password and says what it holds. */
  restoreCheck(password: string): Promise<BackupSummary>
  /** Replaces the vault with the checked backup (the current one is kept) and locks. */
  restoreConfirm(): Promise<{ kept: string | null }>
  keptList(): Promise<KeptCopy[]>
  /** Moves one kept copy to the Trash; returns what's left. */
  keptTrash(name: string): Promise<KeptCopy[]>
  /**
   * Chooses another password manager's CSV export (a native dialog); Rust
   * reads it and keeps its rows until confirmed or cancelled (or the vault
   * locks). `name` is null if cancelled. Nothing changes yet.
   */
  importChoose(): Promise<{ name: string | null; preview?: ImportPreview }>
  /** Imports the chosen export into one new Lens named `name`, or one per folder. */
  importConfirm(
    name: string,
    perFolder: boolean,
    includeDuplicates: boolean,
  ): Promise<{ lenses: number; secrets: number; state: VaultState }>
  /** Drops the chosen export without importing it. */
  importCancel(): Promise<void>
  /** Moves the imported CSV file to the Trash (it holds every password in plain text). */
  importTrashSource(): Promise<void>
  createLens(name: string): Promise<{ id: string; state: VaultState }>
  renameLens(lensId: string, name: string): Promise<VaultState>
  forgetLens(lensId: string): Promise<VaultState>
  restoreLens(lensId: string): Promise<VaultState>
  deleteLensForever(lensId: string): Promise<VaultState>
  addItem(lensId: string, item: NewItem): Promise<VaultState>
  /** Changes a secret in place (same id and position); without a value, the stored one stays. */
  updateItem(lensId: string, itemId: string, edit: ItemEdit): Promise<VaultState>
  deleteItem(lensId: string, itemId: string): Promise<VaultState>
  /** Puts back the secret deleted last (Undo), within 30 seconds; refused after lock. */
  restoreItem(lensId: string, itemId: string): Promise<VaultState>
  revealItem(lensId: string, itemId: string): Promise<string>
  /** Puts the value on the clipboard without returning it; Rust clears it after 30 seconds. */
  copyItem(lensId: string, itemId: string): Promise<void>
  /** Puts a password's username or website on the clipboard; cleared after 30 seconds too. */
  copyItemField(lensId: string, itemId: string, field: 'username' | 'url'): Promise<void>
  /** A new random password from Rust (libsodium), only while unlocked. */
  generatePassword(options: GeneratorOptions): Promise<GeneratedPassword>
  /** A passphrase for the master password: 4 to 8 words from the EFF's long list, joined with hyphens. */
  suggestPassphrase(words: number): Promise<GeneratedPassword>
  /** How strong a typed master password is (advice only). */
  ratePassword(password: string): Promise<PasswordStrength>
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args)
  } catch (error) {
    // Rust rejects with a bare code; anything else (such as a refused command) is a failure.
    throw new VaultApiError(typeof error === 'string' ? error : 'failed')
  }
}

export function createTauriVaultApi(): VaultApi {
  return {
    state: () => call('vault_state'),
    create: (password) => call('vault_create', { password }),
    unlock: (password) => call('vault_unlock', { password }),
    lock: () => call('vault_lock'),
    setAside: () => call('vault_set_aside'),
    backupSave: () => call('backup_save'),
    restoreChoose: () => call('restore_choose'),
    restoreCheck: (password) => call('restore_check', { password }),
    restoreConfirm: () => call('restore_confirm'),
    keptList: () => call('kept_list'),
    keptTrash: (name) => call('kept_trash', { name }),
    changePassword: (current, next, stronger) => call('vault_change_password', { current, new: next, stronger }),
    importChoose: () => call('import_choose'),
    importConfirm: (name, perFolder, includeDuplicates) => call('import_confirm', { name, perFolder, includeDuplicates }),
    importCancel: () => call('import_cancel'),
    importTrashSource: () => call('import_trash_source'),
    createLens: (name) => call('lens_create', { name }),
    renameLens: (lensId, name) => call('lens_rename', { lensId, name }),
    forgetLens: (lensId) => call('lens_forget', { lensId }),
    restoreLens: (lensId) => call('lens_restore', { lensId }),
    deleteLensForever: (lensId) => call('lens_delete', { lensId }),
    addItem: (lensId, { label, type, value, username, url }) =>
      call('item_add', { lensId, label, itemType: type, value, details: { username: username ?? null, url: url ?? null } }),
    updateItem: (lensId, itemId, { label, type, value, username, url }) =>
      call('item_update', {
        lensId,
        itemId,
        label,
        itemType: type,
        value: value ?? null,
        details: { username: username ?? null, url: url ?? null },
      }),
    deleteItem: (lensId, itemId) => call('item_delete', { lensId, itemId }),
    restoreItem: (lensId, itemId) => call('item_restore', { lensId, itemId }),
    revealItem: (lensId, itemId) => call('item_reveal', { lensId, itemId }),
    copyItem: (lensId, itemId) => call('item_copy', { lensId, itemId }),
    copyItemField: (lensId, itemId, field) => call('item_copy_field', { lensId, itemId, field }),
    generatePassword: (options) => call('password_generate', { options }),
    suggestPassphrase: (words) => call('passphrase_generate', { words }),
    ratePassword: (password) => call('password_strength', { password }),
  }
}
