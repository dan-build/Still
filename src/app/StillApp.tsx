import { useEffect, useRef, useState } from 'react'
import RestoreBackupDialog from '@/features/vault/ui/RestoreBackupDialog'
import { createTauriVaultApi, VaultApiError } from '@/platform/tauri/vaultApi'
import { openOldFormat, openReplaced, openVault, restoreKeptCopy, restoreOldCopy, type Startup } from '@/platform/tauri/startup'
import { Button } from '@/shared/ui/Button'
import StillHome from './App'
import LockLayout from './lock/LockLayout'

/** Opens the vault file (or moves an older version's vault into it, once), then shows the app. */
export default function StillApp() {
  const [startup, setStartup] = useState<Startup | null>(null)
  const [busy, setBusy] = useState(false)

  const open = () => openVault(window.localStorage).then(setStartup)

  useEffect(() => {
    open()
  }, [])

  const run = async (step: () => Promise<Startup>) => {
    setBusy(true)
    try {
      setStartup(await step())
    } finally {
      setBusy(false)
    }
  }

  const api = useRef(createTauriVaultApi())
  const [restoreChosen, setRestoreChosen] = useState<{ name: string; modifiedAt?: number | null } | null>(null)
  const [restoreProblem, setRestoreProblem] = useState('')

  // The vault file can't be read: a backup the user saved can replace it.
  const chooseBackup = async () => {
    setRestoreProblem('')
    try {
      const chosen = await api.current.restoreChoose()
      if (chosen.name) setRestoreChosen({ name: chosen.name, modifiedAt: chosen.modifiedAt })
    } catch (error) {
      const code = error instanceof VaultApiError ? error.code : 'failed'
      setRestoreProblem(
        code === 'not-a-vault'
          ? "That file isn't a Still backup."
          : code === 'too-costly'
            ? "That backup needs more memory or time to open than Still ever uses, so it won't be opened."
            : "Couldn't open the backup.",
      )
    }
  }

  const restoreDialog = (
    <RestoreBackupDialog
      chosen={restoreChosen}
      onClose={() => setRestoreChosen(null)}
      onCheck={(password) => api.current.restoreCheck(password)}
      onConfirm={async () => (await api.current.restoreConfirm()).kept}
      onRestored={() => {
        setRestoreChosen(null)
        run(() => openVault(window.localStorage))
      }}
    />
  )
  const problem = restoreProblem && <span className="mt-2 block text-danger">{restoreProblem}</span>

  if (startup === null) return <Message title="Opening Still…" />

  switch (startup.kind) {
    case 'ready':
      return (
        <StillHome
          notice={startup.notice}
          onDamaged={() => setStartup({ kind: 'unreadable', canRestore: true })}
          onReplaced={() => run(() => openVault(window.localStorage))}
        />
      )
    case 'already-open':
      return (
        <Message title="Still is already open">
          Use the Still window that's already open. Only one can use your vault at a time, so this one has stopped. You can quit it.
        </Message>
      )
    case 'unreadable':
      return startup.canRestore ? (
        <Message
          title="Still can't open its vault file"
          action={{ label: 'Use the kept copy', busy, onClick: () => run(restoreKeptCopy) }}
          secondary={{ label: 'Restore from a backup…', onClick: chooseBackup }}
        >
          Nothing was changed. The file is missing, damaged, or from a newer version of Still. Still kept an earlier copy: the file as it
          was before your last change, or the file from before the upgrade to the new format. Either may lack your most recent changes.
          Restore from a backup you saved, or use the kept copy. Nothing is deleted either way.
          {problem}
          {restoreDialog}
        </Message>
      ) : (
        <Message title="Still can't read its vault file" action={{ label: 'Restore from a backup…', busy, onClick: chooseBackup }}>
          Nothing was changed. It may be damaged, or from a newer version of Still. The file and its previous version (vault.json.bak) are
          in Still's app data folder. Keep both safe, and don't create a new vault until they're dealt with. If you saved a backup, you can
          restore it.
          {problem}
          {restoreDialog}
        </Message>
      )
    case 'old-format':
      return (
        <Message
          title="This vault is in the old format"
          action={{ label: 'Open anyway', busy, onClick: () => run(() => openOldFormat(false)) }}
          secondary={{ label: 'Open and upgrade it', onClick: () => run(() => openOldFormat(true)) }}
        >
          Your vault was upgraded to the new format on {new Date(startup.convertedAt).toLocaleDateString()}, but the file there now is in the
          old format: an older copy, or one that was changed. Open it only if you put it back on purpose. Open anyway keeps it as it is;
          upgrading makes it your vault from now on.
        </Message>
      )
    case 'replaced':
      return (
        <Message
          title="This isn't the vault file Still saved last"
          action={{ label: 'Open it', busy, onClick: () => run(() => openReplaced(window.localStorage)) }}
          secondary={{ label: 'Restore from a backup…', onClick: chooseBackup }}
        >
          Nothing was changed. Another file is in its place: an older copy put back (from a backup or another disk, say), or one that
          was changed. It won't have anything saved after that copy was made.
          {!startup.samePassword &&
            ' It also has different password settings, so it may be from before you changed your master password, and your old password may open it. If you open it, change the master password again.'}{' '}
          Open it only if you put it back on purpose. Nothing is deleted either way.
          {problem}
          {restoreDialog}
        </Message>
      )
    case 'file-missing':
      return (
        <Message
          title="Your vault file is missing"
          action={{ label: 'Use the older copy', busy, onClick: () => run(() => restoreOldCopy(window.localStorage)) }}
        >
          Your vault moved into its own file on {new Date(startup.movedAt).toLocaleDateString()}, and that file has gone. Still kept the copy
          from before the move. It doesn't include anything changed since then. Restore the file from a backup if you have one, or use the
          older copy.
        </Message>
      )
    case 'failed':
      return (
        <Message title="Still couldn't open its vault file" action={{ label: 'Try again', busy, onClick: () => run(() => openVault(window.localStorage)) }}>
          Nothing was changed.
        </Message>
      )
  }
}

function Message({
  title,
  children,
  action,
  secondary,
}: {
  title: string
  children?: React.ReactNode
  action?: { label: string; busy: boolean; onClick: () => void }
  /** A second, quieter choice next to the action. */
  secondary?: { label: string; onClick: () => void }
}) {
  // "Opening Still…" shows the mark; every other message is a problem.
  const problem = Boolean(children)
  return (
    <LockLayout
      title={title}
      warning={problem}
      width={400}
      actions={
        action && (
          <div className="flex justify-center gap-2">
            {secondary && (
              <Button size="md" variant="ghost" onClick={secondary.onClick} disabled={action.busy}>
                {secondary.label}
              </Button>
            )}
            <Button size="md" onClick={action.onClick} disabled={action.busy}>
              {action.busy ? 'Working…' : action.label}
            </Button>
          </div>
        )
      }
    >
      {children && <p>{children}</p>}
    </LockLayout>
  )
}
