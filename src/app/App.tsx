import { useState, useEffect, useRef } from 'react'
import LensView from '@/features/lenses/ui/LensView'
import SearchView from '@/features/lenses/ui/SearchView'
import type { SecretOps } from '@/features/lenses/ui/SecretList'
import { GENERATOR_DEFAULTS, GeneratorContext } from '@/features/lenses/model/generator'
import LensNameDialog from '@/features/lenses/ui/LensNameDialog'
import ChangePasswordDialog from '@/features/vault/ui/ChangePasswordDialog'
import ImportDialog from '@/features/vault/ui/ImportDialog'
import KeptCopiesDialog from '@/features/vault/ui/KeptCopiesDialog'
import RestoreBackupDialog from '@/features/vault/ui/RestoreBackupDialog'
import ArchiveView from '@/features/recycle-bin/ui/ArchiveView'
import { onAutoLocked, reportActivity } from '@/platform/tauri/session'
import { createTauriVaultApi, VaultApiError, type VaultApi } from '@/platform/tauri/vaultApi'
import type { GeneratorOptions, ImportPreview, KeptCopy, LensView as Lens, VaultState, VaultStatus, VaultView } from '@/features/vault/model/types'
import { Button } from '@/shared/ui/Button'
import { Icon } from '@/shared/ui/Icon'
import { Toaster, type ToastMessage } from '@/shared/ui/Toast'
import Sidebar, { type Selection } from './shell/Sidebar'
import UnlockScreen, { type UnlockOutcome } from './lock/UnlockScreen'
import CreatePasswordScreen from './lock/CreatePasswordScreen'
import RecoveryScreen from './lock/RecoveryScreen'
import LockLayout from './lock/LockLayout'

// Activity is reported to Rust's auto-lock at most this often.
const ACTIVITY_EVERY_MS = 15_000

const NOTICES = {
  moved: 'Your vault now lives in its own file. The copy from before is kept, unchanged.',
  'old-copy-changed': 'An older version of Still changed its own copy of your vault. This version uses its file, which is unchanged; both are kept.',
  upgraded: 'Your vault was upgraded to the new format: names and labels are now encrypted too. The file from before is kept as {kept}.',
  restored: "Your vault file couldn't be opened, so Still put back the newest copy it had kept. Nothing was deleted.",
}

/**
 * What the app shows. One value, so two screens can never both apply:
 * starting (until Rust says), the unreadable-file message, the recovery
 * screen for orphaned data, creating a vault, unlocking, and the vault.
 */
type Screen = 'starting' | 'unreadable' | 'orphaned' | 'create' | 'unlock' | 'unlocked'

/** The locked screen for a vault status. This page starts locked, so an unlocked status unlocks again. */
function lockedScreen(status: VaultStatus): Screen {
  switch (status) {
    case 'empty':
      return 'create'
    case 'orphaned':
      return 'orphaned'
    case 'unreadable':
      return 'unreadable'
    case 'locked':
    case 'unlocked':
      return 'unlock'
  }
}

interface StillHomeProps {
  /** Shown once, after the vault moved into its file or an older version changed the old copy. */
  notice?: 'moved' | 'old-copy-changed' | 'restored'
  /** Unlocking found the vault's data damaged, and Still kept a copy it can put back. */
  onDamaged?: () => void
  /** Unlock found a vault file Still didn't save last: start-up asks about it (StillApp). */
  onReplaced?: () => void
}

/** Why a chosen CSV file can't be imported, by the code Rust refused it with. */
function importError(code: string): string {
  switch (code) {
    case 'unknown-format':
      return 'Still can’t read this file. It imports CSV exports from Apple Passwords, Chrome, Firefox, Bitwarden, 1Password, KeePassXC, LastPass and Proton Pass.'
    case 'not-utf8':
      return 'This file isn’t UTF-8 text. Export it again as CSV.'
    case 'malformed':
      return 'This file isn’t valid CSV. Export it again from your password manager.'
    case 'empty':
      return 'This file has no entries to import.'
    case 'too-large':
      return 'This file is larger than 10 MB, too large to be a password export.'
    case 'too-many-rows':
      return 'This file has more than 10,000 entries, more than Still imports at once.'
    default:
      return 'Couldn’t read the file.'
  }
}

export default function StillHome({ notice, onDamaged, onReplaced }: StillHomeProps) {
  const apiRef = useRef<VaultApi | null>(null)
  const [view, setView] = useState<VaultView>({ lenses: [], bin: [], unreadable: 0 })
  /** Why the vault locked itself, shown on the unlock screen until the next unlock. */
  const [lockedBecause, setLockedBecause] = useState<string | null>(null)
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [isPasswordOpen, setIsPasswordOpen] = useState(false)
  const [restoreChosen, setRestoreChosen] = useState<{ name: string; modifiedAt?: number | null } | null>(null)
  const [keptCopies, setKeptCopies] = useState<KeptCopy[] | null>(null)
  // A CSV export Rust read for import, shown until imported or cancelled; the key starts each one afresh.
  const [importChosen, setImportChosen] = useState<{ name: string; preview: ImportPreview } | null>(null)
  const [importKey, setImportKey] = useState(0)
  const [selection, setSelection] = useState<Selection | null>(null)
  // The sidebar search; while it has text, the main area shows the results.
  const [query, setQuery] = useState('')
  const searchField = useRef<HTMLInputElement>(null)
  const [toast, setToast] = useState<(ToastMessage & { id: number }) | null>(null)
  // Notices about where the vault lives stay until dismissed, unlike toasts.
  const [shownNotice, setShownNotice] = useState<keyof typeof NOTICES | undefined>(notice)
  // The file an upgrade kept, named in its notice.
  const [keptName, setKeptName] = useState('vault-v1.json')
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const toastId = useRef(0)
  const [screen, setScreen] = useState<Screen>('starting')
  const isUnlocked = screen === 'unlocked'

  // Created on first use. The vault and its keys live in Rust, behind the Tauri commands.
  const api = () => {
    if (!apiRef.current) apiRef.current = createTauriVaultApi()
    return apiRef.current
  }

  // Every change returns the vault as it now is.
  const show = (state: VaultState) => setView(state.view)

  const lenses = view.lenses
  const recycleBin = view.bin
  // The selected Lens, or the first (newest) one when none is chosen.
  const chosen = selection?.kind === 'lens' ? lenses.find((l) => l.id === selection.id) : undefined
  const currentLens: Lens | null = chosen ?? (selection?.kind === 'archive' ? null : (lenses[0] ?? null))
  const searching = query.trim() !== ''
  const showArchive = !searching && selection?.kind === 'archive'
  const sidebarSelection: Selection | null = searching ? null : currentLens ? { kind: 'lens', id: currentLens.id } : selection

  // Rust's help with a new master password (a passphrase, a rating).
  const passwordHelp = {
    suggest: (words: number) => api().suggestPassphrase(words),
    rate: (password: string) => api().ratePassword(password),
  }

  // The password generator's options last until Still quits; nothing is stored.
  const [generatorOptions, setGeneratorOptions] = useState<GeneratorOptions>(GENERATOR_DEFAULTS)
  const generator = {
    generate: (options: GeneratorOptions) => api().generatePassword(options),
    options: generatorOptions,
    setOptions: setGeneratorOptions,
  }

  // Reveal, copy, edit and delete, for the Lens view and search alike.
  const ops: SecretOps = {
    reveal: (lensId, itemId) => api().revealItem(lensId, itemId),
    copy: (lensId, itemId) => api().copyItem(lensId, itemId),
    copyField: (lensId, itemId, field) => api().copyItemField(lensId, itemId, field),
    update: async (lensId, itemId, edit) => show(await api().updateItem(lensId, itemId, edit)),
    remove: async (lensId, itemId) => show(await api().deleteItem(lensId, itemId)),
    restore: async (lensId, itemId) => show(await api().restoreItem(lensId, itemId)),
  }

  useEffect(() => {
    // Rust keeps its keys across a page reload, but this page starts locked,
    // so have Rust forget them too. If that fails, the next unlock replaces them.
    api()
      .lock()
      .catch(() => {})
      .then(() => api().state())
      .then(({ status }) => lockedScreen(status))
      // If Rust can't say, the unlock screen reports what goes wrong.
      .catch((): Screen => 'unlock')
      .then(setScreen)
    // Once, when the app starts: api() is the same object for its life.
  }, [])

  // One toast at a time. Errors stay up longer; the copy toast stays until
  // the clipboard clears, its bar counting down.
  const showToast = (next: ToastMessage) => {
    clearTimeout(toastTimer.current)
    setToast({ ...next, id: ++toastId.current })
    // Long enough to read an error or reach an Undo button.
    const ms = next.countdown ? next.countdown * 1000 : next.action ? 10_000 : next.tone === 'error' ? 6000 : 2200
    toastTimer.current = setTimeout(() => setToast(null), ms)
  }
  useEffect(() => () => clearTimeout(toastTimer.current), [])

  const SAVE_FAILED: ToastMessage = { message: "Couldn't save that change. Nothing was changed. Please try again.", tone: 'error' }

  const createLens = async (name: string) => {
    let id: string
    try {
      const created = await api().createLens(name)
      id = created.id
      show(created.state)
    } catch {
      showToast(SAVE_FAILED)
      return false
    }
    setIsCreateOpen(false)
    setSelection({ kind: 'lens', id })
    return true
  }

  const forgetLens = async (lens: Lens) => {
    try {
      show(await api().forgetLens(lens.id))
    } catch {
      showToast(SAVE_FAILED)
      return
    }
    setSelection(null)
    showToast({ message: `${lens.name} moved to Archive` })
  }

  const restoreFromRecycleBin = async (recycledLens: Lens) => {
    try {
      show(await api().restoreLens(recycledLens.id))
    } catch {
      showToast(SAVE_FAILED)
      return
    }
    showToast({ message: `${recycledLens.name} restored` })
  }

  const deleteForever = async (lens: Lens) => {
    try {
      show(await api().deleteLensForever(lens.id))
    } catch {
      showToast(SAVE_FAILED)
      return
    }
    showToast({ message: `${lens.name} deleted for good` })
  }

  const handleCreatePassword = async (password: string) => {
    const state = await api().create(password)
    show(state)
    // A Lock while it was being created leaves the new vault saved but locked.
    setScreen(state.status === 'unlocked' ? 'unlocked' : 'unlock')
    showToast({ message: 'Vault created' })
  }

  const handleUnlock = async (password: string): Promise<UnlockOutcome> => {
    let result
    try {
      result = await api().unlock(password)
    } catch {
      return 'failed'
    }
    if (!result.ok) {
      if (result.reason === 'unreadable-data' && result.canRestore && onDamaged) {
        onDamaged()
        return result.reason
      }
      if (result.reason === 'file-replaced') {
        onReplaced?.()
        return 'failed'
      }
      if (result.reason !== 'no-vault') return result.reason
      // Start-up couldn't tell; there's no vault to unlock, so offer the right screen.
      const { status } = await api().state().catch(() => ({ status: 'locked' as const }))
      setScreen(lockedScreen(status))
      return 'failed'
    }
    show(result.state)
    setScreen('unlocked')
    setLockedBecause(null)
    if (result.notice === 'upgraded') {
      if (result.kept) setKeptName(result.kept)
      setShownNotice('upgraded')
    }
    if (result.notice === 'upgrade-failed') {
      showToast({ message: "Couldn't upgrade your vault to the new format. It's unchanged, and Still will try again the next time it starts.", tone: 'error' })
    }
    return 'ok'
  }

  const handleBackup = async () => {
    try {
      const { saved } = await api().backupSave()
      if (saved) showToast({ message: `Backup saved as ${saved}` })
    } catch (error) {
      const code = error instanceof VaultApiError ? error.code : 'failed'
      showToast({
        message:
          code === 'needs-upgrade'
            ? 'Your vault is still in the old format. Lock Still and unlock it again to upgrade it, then save a backup.'
            : "Couldn't save the backup. Your vault is unchanged.",
        tone: 'error',
      })
    }
  }

  const handleRestore = async () => {
    try {
      const chosen = await api().restoreChoose()
      if (chosen.name) setRestoreChosen({ name: chosen.name, modifiedAt: chosen.modifiedAt })
    } catch (error) {
      const code = error instanceof VaultApiError ? error.code : 'failed'
      const message =
        code === 'not-a-vault'
          ? "That file isn't a Still backup."
          : code === 'too-costly'
            ? "That backup needs more memory or time to open than Still ever uses, so it won't be opened."
            : "Couldn't open the backup."
      showToast({ message, tone: 'error' })
    }
  }

  const handleImport = async () => {
    try {
      const chosen = await api().importChoose()
      if (chosen.name && chosen.preview) {
        setImportKey((k) => k + 1)
        setImportChosen({ name: chosen.name, preview: chosen.preview })
      }
    } catch (error) {
      const code = error instanceof VaultApiError ? error.code : 'failed'
      showToast({ message: importError(code), tone: 'error' })
    }
  }

  const handleSetAside = async () => {
    await api().setAside()
    setScreen('create')
  }

  // Lock forgets everything shown: Rust drops (and zeroes) its keys, and the
  // open Lens, dialogs and any revealed values go with the unmounted UI.
  const lock = (because: string | null = null) => {
    setLockedBecause(because)
    api().lock().catch(() => showToast({ message: "Couldn't clear the keys from memory. Quit Still to be sure.", tone: 'error' }))
    setScreen('unlock')
    setSelection(null)
    setQuery('')
    setIsCreateOpen(false)
    setIsPasswordOpen(false)
    setRestoreChosen(null)
    setKeptCopies(null)
    setImportChosen(null)
    setView({ lenses: [], bin: [], unreadable: 0 })
    // A copy toast would outlive what it describes; Rust clears the clipboard on lock.
    setToast((current) => (current?.countdown ? null : current))
  }

  // While unlocked: tell Rust someone is here, follow it when it locks the
  // vault by itself (5 minutes idle, the computer sleeping, or the screen locking), and lock on ⌘L.
  useEffect(() => {
    if (!isUnlocked) return
    let last = 0
    const active = () => {
      const now = Date.now()
      if (now - last < ACTIVITY_EVERY_MS) return
      last = now
      reportActivity()
    }
    const shortcut = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return
      const key = e.key.toLowerCase()
      if (key === 'l') {
        e.preventDefault()
        lock()
      } else if (key === 'f') {
        // ⌘F: to the sidebar search.
        e.preventDefault()
        searchField.current?.focus()
        searchField.current?.select()
      }
    }
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const
    for (const name of events) window.addEventListener(name, active, { passive: true })
    window.addEventListener('keydown', shortcut)
    // The reason waits on the unlock screen: a screen lock or a sleep happens
    // while nobody is looking, so a passing toast would go unseen.
    const stopListening = onAutoLocked((reason) => {
      const why = { idle: 'Locked after 5 minutes without activity.', sleep: 'Locked while your computer was asleep.', screen: 'Locked when your screen locked.' }
      lock(why[reason])
    })
    return () => {
      for (const name of events) window.removeEventListener(name, active)
      window.removeEventListener('keydown', shortcut)
      stopListening()
    }
    // Per unlock: lock and showToast only use state setters and refs, so the
    // first render's copies stay correct.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isUnlocked])

  if (screen === 'starting') return null

  const lockedView = {
    unreadable: (
      <LockLayout title="Still can't read its vault file" warning width={400}>
        <p>Nothing was changed. Quit Still and open it again to see your options. Keep the files in Still's app data folder safe.</p>
      </LockLayout>
    ),
    orphaned: <RecoveryScreen onSetAside={handleSetAside} />,
    create: <CreatePasswordScreen onCreate={handleCreatePassword} help={passwordHelp} />,
    unlock: <UnlockScreen onUnlock={handleUnlock} lockedBecause={lockedBecause} />,
  }

  return (
    <>
      {screen !== 'unlocked' ? (
        lockedView[screen]
      ) : (
        <GeneratorContext.Provider value={generator}>
          <div className="flex h-screen w-full overflow-hidden bg-bg text-13 text-g1">
            <Sidebar
              lenses={lenses}
              selected={sidebarSelection}
              archiveCount={recycleBin.length}
              onSelect={(next) => {
                setQuery('')
                setSelection(next)
              }}
              query={query}
              onQuery={setQuery}
              searchRef={searchField}
              onNewLens={() => setIsCreateOpen(true)}
              onLock={() => lock()}
              onChangePassword={() => setIsPasswordOpen(true)}
              onBackup={handleBackup}
              onRestore={handleRestore}
              onImport={handleImport}
              onKeptCopies={() =>
                api()
                  .keptList()
                  .then(setKeptCopies)
                  .catch(() => showToast({ message: "Couldn't list the kept copies.", tone: 'error' }))
              }
            />
            <main className="flex min-w-0 flex-1 flex-col">
              {view.unreadable > 0 && (
                <div role="status" className="mx-3 mt-3 flex items-start gap-2.5 rounded-8 bg-sidebar px-3 py-3 text-13 leading-[1.45] text-g2 shadow-[inset_0_0_0_1px_var(--hairline)]">
                  <Icon name="warning" className="mt-0.5 text-warning" />
                  {view.unreadable === 1
                    ? "1 Lens couldn't be opened. It's kept safe and unchanged."
                    : `${view.unreadable} Lenses couldn't be opened. They're kept safe and unchanged.`}
                </div>
              )}
              {searching ? (
                <SearchView lenses={lenses} query={query} ops={ops} onClear={() => setQuery('')} onToast={showToast} />
              ) : showArchive ? (
                <ArchiveView bin={recycleBin} onRestore={restoreFromRecycleBin} onDeleteForever={deleteForever} />
              ) : currentLens ? (
                <LensView
                  key={currentLens.id}
                  lens={currentLens}
                  onAddItem={async (item) => show(await api().addItem(currentLens.id, item))}
                  ops={ops}
                  onToast={showToast}
                  onForget={() => forgetLens(currentLens)}
                  onRename={async (name) => {
                    try {
                      show(await api().renameLens(currentLens.id, name))
                    } catch {
                      showToast(SAVE_FAILED)
                      return false
                    }
                    return true
                  }}
                />
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 pb-10 text-center">
                  <div className="mb-2 flex size-10 items-center justify-center rounded-8 bg-sidebar text-g4 shadow-[inset_0_0_0_1px_var(--hairline)]">
                    <Icon name="lens" />
                  </div>
                  <h1 className="text-14 font-semibold">No Lenses yet</h1>
                  <p className="mb-3 max-w-[300px] text-13 leading-[1.5] text-g3">
                    A Lens is an encrypted collection of secrets. Make one for each part of your life.
                  </p>
                  <Button variant="primary" size="md" icon="plus" onClick={() => setIsCreateOpen(true)}>
                    Create a Lens
                  </Button>
                </div>
              )}
            </main>

            <LensNameDialog open={isCreateOpen} onClose={() => setIsCreateOpen(false)} onSubmit={createLens} />
            <RestoreBackupDialog
              chosen={restoreChosen}
              onClose={() => setRestoreChosen(null)}
              onCheck={(password) => api().restoreCheck(password)}
              onConfirm={async () => (await api().restoreConfirm()).kept}
              onRestored={() => lock("Backup restored. Unlock it with the backup's password.")}
            />
            <ImportDialog
              key={importKey}
              chosen={importChosen}
              onCancel={() => {
                setImportChosen(null)
                api()
                  .importCancel()
                  .catch(() => {})
              }}
              onConfirm={async (name, perFolder, includeDuplicates) => {
                const { lenses: added, secrets, state } = await api().importConfirm(name, perFolder, includeDuplicates)
                show(state)
                // The new Lenses are at the top: show the first.
                setQuery('')
                setSelection(null)
                return { lenses: added, secrets }
              }}
              onTrash={() => api().importTrashSource()}
              onDone={(message) => {
                setImportChosen(null)
                if (message) showToast({ message })
              }}
            />
            <KeptCopiesDialog
              copies={keptCopies}
              onClose={() => setKeptCopies(null)}
              onTrash={(name) => api().keptTrash(name)}
              onError={(message) => showToast({ message, tone: 'error' })}
            />
            <ChangePasswordDialog
              open={isPasswordOpen}
              onClose={() => setIsPasswordOpen(false)}
              onChange={async (current, next, stronger) => {
                const { state, olderCopies } = await api().changePassword(current, next, stronger)
                show(state)
                return olderCopies
              }}
              onChanged={() => {
                setIsPasswordOpen(false)
                showToast({ message: 'Master password changed' })
              }}
              help={passwordHelp}
            />
          </div>
        </GeneratorContext.Provider>
      )}

      {shownNotice && (
        <div
         
          role="status"
          className="fixed top-3 left-1/2 z-40 flex w-[min(560px,calc(100vw-2rem))] -translate-x-1/2 items-center gap-2.5 rounded-8 bg-sidebar py-2 pr-2 pl-3 text-13 leading-[1.45] text-g2 shadow-[inset_0_0_0_1px_var(--hairline)]"
        >
          {shownNotice === 'old-copy-changed' && <Icon name="warning" className="text-warning" />}
          <p className="flex-1">{NOTICES[shownNotice].replace('{kept}', keptName)}</p>
          <Button onClick={() => setShownNotice(undefined)}>OK</Button>
        </div>
      )}

      {/* On every screen, so messages about locking show on the lock screen. */}
      <Toaster toast={toast} />
    </>
  )
}
