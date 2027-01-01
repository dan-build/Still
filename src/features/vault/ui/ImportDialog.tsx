import { useRef, useState } from 'react'
import type { ImportPreview, ImportSkip, ImportSource } from '@/features/vault/model/types'
import { VaultApiError } from '@/platform/tauri/vaultApi'
import { Button } from '@/shared/ui/Button'
import { Dialog } from '@/shared/ui/Dialog'
import { SegmentedControl } from '@/shared/ui/SegmentedControl'
import { TextField } from '@/shared/ui/TextField'

export const SOURCE_NAMES: Record<ImportSource, string> = {
  'apple-passwords': 'Apple Passwords',
  chrome: 'Chrome',
  firefox: 'Firefox',
  bitwarden: 'Bitwarden',
  '1password': '1Password',
  keepassxc: 'KeePassXC',
  lastpass: 'LastPass',
  'proton-pass': 'Proton Pass',
}

const SKIP_REASONS: Record<ImportSkip['reason'], [string, string]> = {
  'no-password': ['has no password', 'have no password'],
  'empty-note': ['is an empty note', 'are empty notes'],
  unsupported: ['is a card, identity or other kind Still doesn’t keep', 'are cards, identities or other kinds Still doesn’t keep'],
  'username-too-long': ['has a username longer than 256 characters', 'have a username longer than 256 characters'],
  'url-too-long': ['has a website longer than 2,048 characters', 'have a website longer than 2,048 characters'],
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`

/** The host of a website, for the list: https://www.example.com/login → example.com. */
function host(url: string): string {
  const rest = url.includes('://') ? url.slice(url.indexOf('://') + 3) : url
  const authority = rest.split(/[/?#]/)[0].split('@').pop() ?? ''
  return authority.replace(/:\d+$/, '').replace(/^www\./i, '').toLowerCase()
}

interface ImportDialogProps {
  /** The export chosen in the open dialog, as Rust read it. */
  chosen: { name: string; preview: ImportPreview } | null
  /** Drops the chosen export and closes. */
  onCancel: () => void
  onConfirm: (name: string, perFolder: boolean, includeDuplicates: boolean) => Promise<{ lenses: number; secrets: number }>
  onTrash: () => Promise<void>
  /** Closes after an import, with a message for a toast, if any. */
  onDone: (message: string | null) => void
}

/**
 * Import another password manager's CSV export: what Rust read from it (never
 * a password), where it goes, then, once imported, the offer to move the
 * plain-text file to the Trash.
 */
export default function ImportDialog({ chosen, onCancel, onConfirm, onTrash, onDone }: ImportDialogProps) {
  const sourceName = chosen ? SOURCE_NAMES[chosen.preview.source] : ''
  const [lensName, setLensName] = useState(`Imported from ${sourceName}`)
  const [perFolder, setPerFolder] = useState(false)
  const [includeDuplicates, setIncludeDuplicates] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ lenses: number; secrets: number } | null>(null)
  const field = useRef<HTMLInputElement>(null)

  const rows = chosen?.preview.rows ?? []
  const importing = rows.filter((row) => includeDuplicates || !row.duplicate)
  const withNotes = importing.filter((row) => row.hasNotes).length
  const passwords = importing.filter((row) => row.type === 'password').length
  const notes = importing.length - passwords + withNotes
  const secrets = importing.length + withNotes
  const duplicates = rows.filter((row) => row.duplicate).length
  const folders = [...new Set(rows.map((row) => row.folder).filter(Boolean))]
  const skipped = chosen?.preview.skipped ?? []
  const skippedBy = Object.entries(
    skipped.reduce<Record<string, number>>((counts, skip) => ({ ...counts, [skip.reason]: (counts[skip.reason] ?? 0) + 1 }), {}),
  ) as [ImportSkip['reason'], number][]
  const oneTimeCodes = chosen?.preview.oneTimeCodes ?? 0

  const confirm = async () => {
    if (busy || secrets === 0 || !lensName.trim()) return
    setBusy(true)
    setError('')
    try {
      setResult(await onConfirm(lensName, perFolder, includeDuplicates))
    } catch (err) {
      const code = err instanceof VaultApiError ? err.code : 'failed'
      setError(
        code === 'nothing-chosen'
          ? 'The file is no longer open. Choose it again.'
          : code === 'empty-name'
            ? 'Give the new Lens a name.'
            : 'Couldn’t import. Your vault is unchanged.',
      )
    } finally {
      setBusy(false)
    }
  }

  const trash = async () => {
    setBusy(true)
    setError('')
    try {
      await onTrash()
      onDone(`${chosen?.name ?? 'The file'} moved to the Trash.`)
    } catch {
      setError('Couldn’t move the file to the Trash. Delete it yourself in the Finder.')
    } finally {
      setBusy(false)
    }
  }

  if (result) {
    const where = result.lenses === 1 && !perFolder ? lensName.trim() : plural(result.lenses, 'new Lens', 'new Lenses')
    return (
      <Dialog
        open={chosen !== null}
        onClose={() => onDone(null)}
        dismissible={!busy}
        width={440}
        title="Import complete"
        footer={
          <>
            <Button variant="ghost" onClick={() => onDone(null)} disabled={busy}>
              Keep the file
            </Button>
            <Button variant="primary" onClick={trash} disabled={busy}>
              Move to Trash
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-2 text-13 leading-[1.5] text-g3">
          <p className="font-medium text-g1">
            {plural(result.secrets, 'secret', 'secrets')} added to {where}.
          </p>
          <p>
            <span className="font-mono text-12 text-g2">{chosen?.name}</span> still holds these passwords in plain text. Move it to the
            Trash, then empty the Trash, once you no longer need it.
          </p>
          {error && (
            <p role="alert" className="text-12 text-danger">
              {error}
            </p>
          )}
        </div>
      </Dialog>
    )
  }

  return (
    <Dialog
      open={chosen !== null}
      onClose={() => !busy && onCancel()}
      dismissible={!busy}
      width={480}
      title={`Import from ${sourceName}`}
      description={chosen?.name}
      initialFocus={field}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={confirm} disabled={busy || secrets === 0 || !lensName.trim()}>
            {busy ? 'Importing…' : secrets === 0 ? 'Nothing to import' : `Import ${plural(secrets, 'secret', 'secrets')}`}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 text-13 leading-[1.5] text-g3">
        <div className="flex flex-col gap-1">
          <p className="font-medium text-g1">
            {secrets === 0
              ? 'Nothing new to import.'
              : `${plural(passwords, 'password', 'passwords')} and ${plural(notes, 'note', 'notes')} will be imported.`}
          </p>
          {withNotes > 0 && (
            <p>
              The notes on {plural(withNotes, 'password', 'passwords')} become notes of their own, next to {withNotes === 1 ? 'it' : 'them'}.
            </p>
          )}
        </div>

        <TextField
          ref={field}
          label={perFolder ? 'Lens for entries without a folder' : 'Lens name'}
          hint={perFolder ? undefined : 'A new Lens, made for these secrets.'}
          value={lensName}
          disabled={busy}
          error={lensName.trim() ? undefined : 'Give the new Lens a name.'}
          onChange={(e) => setLensName(e.target.value)}
        />
        {folders.length > 0 && (
          <SegmentedControl
            label="Put them in"
            options={[
              { value: 'one', label: 'One Lens' },
              { value: 'folders', label: `A Lens per folder (${folders.length})` },
            ]}
            value={perFolder ? 'folders' : 'one'}
            onChange={(v) => setPerFolder(v === 'folders')}
          />
        )}
        {duplicates > 0 && (
          <SegmentedControl
            label={`${plural(duplicates, 'entry looks', 'entries look')} like secrets you already have`}
            options={[
              { value: 'skip', label: 'Skip them' },
              { value: 'import', label: 'Import them too' },
            ]}
            value={includeDuplicates ? 'import' : 'skip'}
            onChange={(v) => setIncludeDuplicates(v === 'import')}
          />
        )}

        {rows.length > 0 && (
          <ul aria-label="Entries in the file" className="flex max-h-44 flex-col gap-2 overflow-y-auto rounded-8 border border-hairline bg-field p-3">
            {rows.map((row, i) => {
              const left = row.duplicate && !includeDuplicates
              const detail = [row.username, host(row.url), perFolder ? row.folder : ''].filter(Boolean).join(' · ')
              return (
                <li key={i} className="flex items-baseline gap-2">
                  <span className={`truncate ${left ? 'text-g4' : 'text-g1'}`}>{row.label}</span>
                  {detail && <span className="min-w-0 flex-1 truncate text-12 text-g4">{detail}</span>}
                  <span className="ml-auto shrink-0 text-12 text-g4">
                    {left ? 'Duplicate, skipped' : row.type === 'note' ? 'Note' : row.hasNotes ? 'With notes' : ''}
                  </span>
                </li>
              )
            })}
          </ul>
        )}

        {(skipped.length > 0 || oneTimeCodes > 0) && (
          <div className="flex flex-col gap-1 text-12 text-g4">
            {skippedBy.map(([reason, count]) => (
              <p key={reason}>
                {plural(count, 'entry', 'entries')} {SKIP_REASONS[reason][count === 1 ? 0 : 1]}, so {count === 1 ? 'it isn’t' : 'they aren’t'}{' '}
                imported.
              </p>
            ))}
            {oneTimeCodes > 0 && (
              <p>
                {plural(oneTimeCodes, 'entry has', 'entries have')} a one-time-code secret. Still doesn’t keep those: keep them in your
                authenticator app.
              </p>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-12 text-danger">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  )
}
