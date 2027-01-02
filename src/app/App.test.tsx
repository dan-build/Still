// @vitest-environment happy-dom
//
// UI tests for src/app/App.tsx: they drive the real UI against src/test/fakeVaultApi.ts,
// an in-memory stand-in for the vault commands, and check what the UI asks of
// them and shows. How the vault is stored is Rust's job, tested in
// crates/still-core against the golden vaults and fixtures/vault-behaviour-v1.
//
// `it.fails` marks a known bug. The test body says what should happen; it
// fails today. When a fix lands, change `it.fails` to `it` in the same commit.
// Each `it.fails` has a passing sibling that runs the same steps, so a broken
// step can't make a known-bug test "pass" by accident.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeVault, fakeLens, type FakeLens } from '@/test/fakeVaultApi'
import type { ImportRow } from '@/features/vault/model/types'

// The vault commands, answered by whichever FakeVault the test set up.
const current = vi.hoisted(() => ({ vault: undefined as unknown }))
vi.mock('@/platform/tauri/vaultApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/tauri/vaultApi')>()),
  createTauriVaultApi: () => current.vault,
}))
// Rust's auto-lock: the test can fire the vault-locked event and count activity reports.
const autoLock = vi.hoisted(() => ({ fire: undefined as undefined | ((reason: 'idle' | 'sleep' | 'screen') => void), activity: 0 }))
vi.mock('@/platform/tauri/session', () => ({
  reportActivity: () => { autoLock.activity += 1 },
  onAutoLocked: (onLocked: (reason: 'idle' | 'sleep' | 'screen') => void) => {
    autoLock.fire = onLocked
    return () => { if (autoLock.fire === onLocked) autoLock.fire = undefined }
  },
}))

import StillHome from './App'

// ---- set-up -------------------------------------------------------------------

const PASSWORD = 'test-password-1'
const DAY = 24 * 60 * 60 * 1000

/** A stored vault (locked), with the given Lenses, made current for the app. */
function seedVault({ lenses = [], bin = [], password = PASSWORD }: { lenses?: FakeLens[]; bin?: FakeLens[]; password?: string } = {}) {
  const vault = new FakeVault({ password, lenses, bin })
  current.vault = vault
  return vault
}

/** No vault stored. */
function freshInstall() {
  const vault = new FakeVault()
  current.vault = vault
  return vault
}

const lens = (vault: FakeVault, name: string) => [...vault.lenses, ...vault.bin].find((l) => l.name === name)!
const lensNames = (list: FakeLens[]) => list.map((l) => l.name)

// ---- UI steps -----------------------------------------------------------------

async function enterPassword(password = PASSWORD) {
  fireEvent.change(await screen.findByPlaceholderText('Master password'), { target: { value: password } })
  fireEvent.click(screen.getByRole('button', { name: 'Unlock' }))
}

async function unlock(password = PASSWORD) {
  render(createElement(StillHome))
  await enterPassword(password)
  await screen.findByRole('button', { name: /^Archive/ })
}

async function openLens(name: string) {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${name},`) }))
  await screen.findByRole('heading', { name, level: 1 })
}

async function forgetOpenLens() {
  fireEvent.click(screen.getByRole('button', { name: 'Lens actions' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Forget Lens' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Forget Lens' }))
}

async function openArchive() {
  fireEvent.click(screen.getByRole('button', { name: /^Archive/ }))
  await screen.findByRole('heading', { name: 'Archive', level: 1 })
}

async function createLens(name: string) {
  fireEvent.click(screen.getByRole('button', { name: 'New Lens' }))
  fireEvent.change(await screen.findByPlaceholderText('e.g. Banking Keys'), { target: { value: name } })
  fireEvent.click(screen.getByRole('button', { name: 'Create Lens' }))
}

// The Lens header's Add secret (an empty Lens shows a second one).
const openAddSecret = () => fireEvent.click(screen.getAllByRole('button', { name: 'Add secret' })[0])

async function addSecret(label: string, value: string) {
  openAddSecret()
  fireEvent.change(await screen.findByPlaceholderText('What is this for?'), { target: { value: label } })
  fireEvent.change(screen.getByPlaceholderText('Paste or type the secret here…'), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: 'Add secret' }))
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

// ---- tests ----------------------------------------------------------------------

describe('unlock', () => {
  it('shows every Lens once unlocked', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha'), fakeLens('l2', 'Beta')] })
    await unlock()
    await screen.findAllByText('Alpha')
    await screen.findAllByText('Beta')
  })

  it('shows an error and stays locked on a wrong password', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    render(createElement(StillHome))
    await enterPassword('not-the-password')

    await screen.findByText('Incorrect password. Try again.')
    expect(screen.queryByRole('button', { name: /^Archive/ })).toBeNull()
  })

  it('unlocks a vault whose password is only spaces (B7)', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')], password: '        ' })
    await unlock('        ')
  })

  it('reports unreadable vault data differently from a wrong password (S4)', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] }).unreadableData = true
    render(createElement(StillHome))
    await enterPassword()

    await screen.findByText(/couldn.t read this vault/i)
  })
})

describe('after the vault moved into its file', () => {
  it('says so on the unlock screen, and keeps saying it until dismissed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
      render(createElement(StillHome, { notice: 'moved' }))
      await screen.findByPlaceholderText('Master password')
      const notice = () => screen.queryByText(/Your vault now lives in its own file\./)
      expect(notice()).not.toBeNull()
      act(() => vi.advanceTimersByTime(60_000))
      expect(notice()).not.toBeNull()

      fireEvent.click(screen.getByRole('button', { name: 'OK' }))
      expect(notice()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the upgrade to the new vault format', () => {
  it('says the vault was upgraded, until dismissed', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] }).unlockNotice = 'upgraded'
    await unlock()
    const notice = await screen.findByText(/Your vault was upgraded to the new format/)
    expect(notice.textContent).toContain('kept as vault-v1-2.json')
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(screen.queryByText(/Your vault was upgraded/)).toBeNull()
  })

  it('says when the upgrade failed, and still opens the vault', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] }).unlockNotice = 'upgrade-failed'
    await unlock()
    const toast = await screen.findByText(/Couldn't upgrade your vault to the new format/)
    // Rust tries again only after a restart, not at the next unlock.
    expect(toast.textContent).toContain('the next time it starts')
    await screen.findAllByText('Alpha')
  })

  it('hands damaged data with a kept copy to the start-up screens', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    vault.unreadableData = true
    vault.canRestore = true
    const onDamaged = vi.fn()
    render(createElement(StillHome, { onDamaged }))
    await enterPassword()
    await waitFor(() => expect(onDamaged).toHaveBeenCalledOnce())
  })

  it('hands an unlock that finds another vault file to the start-up screens', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    vault.replacedFile = true
    const onReplaced = vi.fn()
    render(createElement(StillHome, { onReplaced }))
    await enterPassword()
    await waitFor(() => expect(onReplaced).toHaveBeenCalledOnce())
    expect(screen.queryByText('Alpha')).toBeNull()
  })

  it('says damaged data could not be read when there is no kept copy', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    vault.unreadableData = true
    const onDamaged = vi.fn()
    render(createElement(StillHome, { onDamaged }))
    await enterPassword()
    await screen.findByText("Still couldn't read this vault's data. Nothing was changed.")
    expect(onDamaged).not.toHaveBeenCalled()
  })

  it('offers nothing that could write over a vault file that became unreadable', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] }).unreadableFile = true
    render(createElement(StillHome))
    await screen.findByText("Still can't read its vault file")
    expect(screen.queryByLabelText('Master password')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('auto-lock', () => {
  for (const [reason, message] of [
    ['idle', 'Locked after 5 minutes without activity.'],
    ['sleep', 'Locked while your computer was asleep.'],
    ['screen', 'Locked when your screen locked.'],
  ] as const) {
    it(`returns to the unlock screen and says why when Rust locks (${reason})`, async () => {
      seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
      await unlock()
      await openLens('Alpha')
      act(() => autoLock.fire!(reason))

      await screen.findByPlaceholderText('Master password')
      expect(screen.getByText(message)).toBeTruthy()
      expect(screen.queryByText('Alpha')).toBeNull()
    })

    // A screen lock happens while nobody is looking, so the reason has to
    // wait on the unlock screen, not pass as a 2-second toast.
    it(`still says why it locked after a while away (${reason})`, async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
        await unlock()
        await waitFor(() => expect(autoLock.fire).toBeDefined())
        act(() => autoLock.fire!(reason))
        await screen.findByPlaceholderText('Master password')
        act(() => vi.advanceTimersByTime(60_000))
        expect(screen.getByText(message)).toBeTruthy()
      } finally {
        vi.useRealTimers()
      }
    })
  }

  it('reports activity at most every 15 seconds, and only while unlocked', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    render(createElement(StillHome))
    await screen.findByPlaceholderText('Master password')
    autoLock.activity = 0
    fireEvent.keyDown(window, { key: 'a' })
    expect(autoLock.activity).toBe(0)
    expect(autoLock.fire).toBeUndefined()
    cleanup()

    await unlock()
    // The listeners attach in an effect after the unlocked screen renders,
    // together with the auto-lock subscription; wait for it, or a slow
    // machine sends the keys before anyone listens.
    await waitFor(() => expect(autoLock.fire).toBeDefined())
    autoLock.activity = 0
    fireEvent.keyDown(window, { key: 'a' })
    fireEvent.pointerDown(window)
    fireEvent.keyDown(window, { key: 'b' })
    expect(autoLock.activity).toBe(1)
  })
})

describe('lock', () => {
  it('has Rust forget any keys as soon as the app starts, before asking what to show', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    vault.unlocked = true
    render(createElement(StillHome))
    await screen.findByPlaceholderText('Master password')
    expect(vault.calls.slice(0, 2)).toEqual(['lock', 'state'])
    expect(vault.unlocked).toBe(false)
  })

  it('returns to the unlock screen', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    fireEvent.click(screen.getByRole('button', { name: 'Lock' }))

    await screen.findByPlaceholderText('Master password')
    expect(screen.queryByRole('button', { name: /^Archive/ })).toBeNull()
    expect(vault.unlocked).toBe(false)
  })

  it('closes the open Lens, so it is not shown again after unlocking (S1)', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    fireEvent.click(screen.getByRole('button', { name: 'Lock' }))
    await enterPassword()
    await screen.findByRole('button', { name: /^Archive/ })

    expect(screen.queryByRole('button', { name: 'Forget Lens' })).toBeNull()
  })
})

describe('secrets', () => {
  it('adds a secret', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    await addSecret('GitHub', 'ghp-123')

    await screen.findByText('GitHub')
    expect(lens(vault, 'Alpha').items.find((i) => i.label === 'GitHub')).toMatchObject({ type: 'password', value: 'ghp-123' })
    expect(screen.queryByText('ghp-123')).toBeNull()
  })

  it('sends a secret exactly as typed, including edge spaces and line breaks (B3)', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    await addSecret('Spaced', '  spaced out \n')

    await waitFor(() => expect(lens(vault, 'Alpha').items.find((i) => i.label === 'Spaced')?.value).toBe('  spaced out \n'))
  })

  it('points out edge spaces and removes them on request', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    openAddSecret()
    fireEvent.change(await screen.findByPlaceholderText('What is this for?'), { target: { value: 'Token' } })
    const value = screen.getByPlaceholderText('Paste or type the secret here…') as HTMLTextAreaElement
    fireEvent.change(value, { target: { value: 'tok-123\n' } })

    await screen.findByText('This secret starts or ends with a space or line break. It will be kept exactly as typed.')
    fireEvent.click(screen.getByRole('button', { name: 'Remove them' }))
    expect(value.value).toBe('tok-123')
    expect(screen.queryByRole('button', { name: 'Remove them' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Add secret' }))
    await waitFor(() => expect(lens(vault, 'Alpha').items.find((i) => i.label === 'Token')?.value).toBe('tok-123'))
  })

  it('refuses a secret that is only spaces or line breaks, and says why', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    openAddSecret()
    fireEvent.change(await screen.findByPlaceholderText('What is this for?'), { target: { value: 'Blank' } })
    fireEvent.change(screen.getByPlaceholderText('Paste or type the secret here…'), { target: { value: '  \n ' } })

    await screen.findByText("A secret can't be only spaces or line breaks.")
    expect((screen.getByRole('button', { name: 'Add secret' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('turns off spellcheck and autocorrect for the secret value', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    openAddSecret()
    const value = await screen.findByPlaceholderText('Paste or type the secret here…')

    expect(value.getAttribute('spellcheck')).toBe('false')
    expect(value.getAttribute('autocorrect')).toBe('off')
    expect(value.getAttribute('autocomplete')).toBe('off')
  })

  it('copies a secret without revealing it in the page', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    const writeText = vi.fn()
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await unlock()
    await openLens('Alpha')
    fireEvent.click(screen.getByRole('button', { name: 'Copy Alpha secret' }))

    await screen.findByText('Alpha secret copied')
    expect(vault.clipboard).toEqual(['value-of-l1'])
    expect(vault.calls).not.toContain('revealItem')
    expect(writeText).not.toHaveBeenCalled()
    expect(screen.queryByText('value-of-l1')).toBeNull()
  })

  it('reveals a saved secret', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    fireEvent.click(screen.getByRole('button', { name: 'Reveal Alpha secret' }))

    await screen.findByText('value-of-l1')
  })

  // A revealed value lives in the page, so it shouldn't stay there unwatched.
  async function revealAlpha() {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    fireEvent.click(screen.getByRole('button', { name: 'Reveal Alpha secret' }))
    await screen.findByText('value-of-l1')
  }

  it('hides a revealed secret after 30 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await revealAlpha()
      act(() => vi.advanceTimersByTime(30_000))
      expect(screen.queryByText('value-of-l1')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a revealed secret shown for under 30 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await revealAlpha()
      act(() => vi.advanceTimersByTime(29_000))
      expect(screen.queryByText('value-of-l1')).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  /** Makes the page hidden or visible, as minimising or hiding the window does. */
  function setVisibility(state: 'hidden' | 'visible') {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
  }

  it('hides revealed secrets when the window is hidden', async () => {
    await revealAlpha()
    try {
      setVisibility('hidden')
      expect(screen.queryByText('value-of-l1')).toBeNull()
    } finally {
      setVisibility('visible')
    }
  })

  it('keeps revealed secrets while the window stays visible', async () => {
    await revealAlpha()
    setVisibility('visible')
    expect(screen.queryByText('value-of-l1')).not.toBeNull()
  })

  it('shows a revealed secret with its spaces and line breaks intact', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    await addSecret('Spaced', '  two-spaces-in-front\nsecond line')
    const reveal = (await screen.findByRole('button', { name: 'Reveal Spaced' })) as HTMLButtonElement
    await waitFor(() => expect(reveal.disabled).toBe(false))
    fireEvent.click(reveal)

    await waitFor(() =>
      expect(screen.getAllByTestId('secret-value').map((el) => el.textContent)).toContain('  two-spaces-in-front\nsecond line'),
    )
    const shown = screen.getAllByTestId('secret-value').find((el) => el.textContent?.startsWith('  two'))!
    // Without pre-wrap, the browser would collapse the leading spaces and the line break.
    expect(shown.className).toContain('whitespace-pre-wrap')
  })

  it('edits a secret\'s label and type, sending no value so the stored one stays', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    const update = vi.spyOn(vault, 'updateItem')
    await unlock()
    await openLens('Alpha')
    fireEvent.click(screen.getByRole('button', { name: 'Edit Alpha secret' }))

    const label = (await screen.findByLabelText('Label')) as HTMLInputElement
    expect(label.value).toBe('Alpha secret')
    expect((screen.getByLabelText('New value') as HTMLTextAreaElement).value).toBe('')
    fireEvent.change(label, { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByRole('radio', { name: 'API key' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await screen.findByText('Renamed')
    // An edit always sends the username and website; an API key has neither.
    expect(update).toHaveBeenCalledWith('l1', 'l1-item', { label: 'Renamed', type: 'key', username: '', url: '' })
    expect(lens(vault, 'Alpha').items[0]).toMatchObject({ id: 'l1-item', label: 'Renamed', type: 'key', value: 'value-of-l1' })
  })

  it('replaces a secret\'s value when a new one is typed', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    fireEvent.click(screen.getByRole('button', { name: 'Edit Alpha secret' }))
    fireEvent.change(await screen.findByLabelText('New value'), { target: { value: '  new value\n' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(lens(vault, 'Alpha').items[0].value).toBe('  new value\n'))
    expect(lens(vault, 'Alpha').items.map((i) => i.id)).toEqual(['l1-item'])
  })

  it('generates a password into the value field, masked, and adds it', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    openAddSecret()
    fireEvent.change(await screen.findByPlaceholderText('What is this for?'), { target: { value: 'Shop' } })
    const value = screen.getByPlaceholderText('Paste or type the secret here…') as HTMLTextAreaElement
    expect(screen.queryByRole('slider', { name: 'Length' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Generate a password' }))
    await waitFor(() => expect(value.value).toBe('generated-1'.padEnd(20, 'x')))
    expect(value.className).toContain('[-webkit-text-security:disc]')
    expect(vault.generated).toEqual([
      { length: 20, lower: true, upper: true, digits: true, symbols: true, avoidLookAlikes: true },
    ])
    expect((screen.getByRole('slider', { name: 'Length' }) as HTMLInputElement).value).toBe('20')
    screen.getByText('About 120 bits: strong')

    fireEvent.click(screen.getByRole('button', { name: 'Add secret' }))
    await waitFor(() => expect(lens(vault, 'Alpha').items.find((i) => i.label === 'Shop')?.value).toBe('generated-1'.padEnd(20, 'x')))
  })

  it('makes a new password when an option changes, and keeps the options until Still quits', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    openAddSecret()
    fireEvent.click(await screen.findByRole('button', { name: 'Generate a password' }))
    const length = (await screen.findByRole('slider', { name: 'Length' })) as HTMLInputElement
    fireEvent.change(length, { target: { value: '8' } })
    fireEvent.click(screen.getByRole('button', { name: 'Symbols' }))
    fireEvent.click(screen.getByRole('button', { name: 'No look-alikes' }))
    await screen.findByText('About 48 bits: weak')
    expect(vault.generated.at(-1)).toEqual({ length: 8, lower: true, upper: true, digits: true, symbols: false, avoidLookAlikes: false })
    expect(screen.getByRole('button', { name: 'Symbols' }).getAttribute('aria-pressed')).toBe('false')

    // The next dialog starts from the same options.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    openAddSecret()
    fireEvent.click(await screen.findByRole('button', { name: 'Generate a password' }))
    await waitFor(() => expect(vault.generated).toHaveLength(5))
    expect(vault.generated.at(-1)).toMatchObject({ length: 8, symbols: false, avoidLookAlikes: false })
  })

  it('keeps at least one kind of character chosen', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    openAddSecret()
    fireEvent.click(await screen.findByRole('button', { name: 'Generate a password' }))
    await screen.findByRole('slider', { name: 'Length' })
    for (const kind of ['Lowercase letters', 'Uppercase letters', 'Digits']) {
      fireEvent.click(screen.getByRole('button', { name: kind }))
    }
    const symbols = screen.getByRole('button', { name: 'Symbols' }) as HTMLButtonElement
    await waitFor(() => expect(symbols.disabled).toBe(true))
    expect(symbols.getAttribute('aria-pressed')).toBe('true')
  })

  it('offers the generator for passwords only, and drops the strength once the value is typed over', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    openAddSecret()
    fireEvent.click(await screen.findByRole('button', { name: 'Generate a password' }))
    await screen.findByText('About 120 bits: strong')
    fireEvent.change(screen.getByPlaceholderText('Paste or type the secret here…'), { target: { value: 'typed' } })
    expect(screen.queryByText(/bits:/)).toBeNull()
    expect(screen.queryByRole('slider', { name: 'Length' })).toBeNull()

    fireEvent.click(screen.getByRole('radio', { name: 'API key' }))
    expect(screen.queryByRole('button', { name: 'Generate a password' })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: 'Note' }))
    expect(screen.queryByRole('button', { name: 'Generate a password' })).toBeNull()
  })

  it('generates a new value when editing a password', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    fireEvent.click(screen.getByRole('button', { name: 'Edit Alpha secret' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Generate a password' }))
    await waitFor(() => expect((screen.getByLabelText('New value') as HTMLTextAreaElement).value).toBe('generated-1'.padEnd(20, 'x')))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(lens(vault, 'Alpha').items[0].value).toBe('generated-1'.padEnd(20, 'x')))
  })

  it('says so when a password could not be made', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    vi.spyOn(vault, 'generatePassword').mockRejectedValue(new Error('failed'))
    await unlock()
    await openLens('Alpha')
    openAddSecret()
    fireEvent.click(await screen.findByRole('button', { name: 'Generate a password' }))
    await screen.findByText("Couldn't make a password. Try again.")
    expect((screen.getByPlaceholderText('Paste or type the secret here…') as HTMLTextAreaElement).value).toBe('')
  })

  it('adds a password with a username and website, shown under its label and found by search', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    openAddSecret()
    fireEvent.change(await screen.findByPlaceholderText('What is this for?'), { target: { value: 'Shop' } })
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: ' me@example.com ' } })
    fireEvent.change(screen.getByPlaceholderText('Paste or type the secret here…'), { target: { value: 'pw' } })
    fireEvent.change(screen.getByLabelText('Website'), { target: { value: 'https://shop.example' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add secret' }))

    await screen.findByText('me@example.com')
    expect(lens(vault, 'Alpha').items.find((i) => i.label === 'Shop')).toMatchObject({
      username: 'me@example.com',
      url: 'https://shop.example',
      value: 'pw',
    })

    // Search finds it by username and by website.
    fireEvent.change(screen.getByPlaceholderText(/Search/), { target: { value: 'me@exa' } })
    await screen.findByRole('list', { name: 'Matches in Alpha' })
    expect(screen.getByText('Shop')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText(/Search/), { target: { value: 'shop.example' } })
    await waitFor(() => expect(screen.getAllByText('Shop').length).toBeGreaterThan(0))
    fireEvent.change(screen.getByPlaceholderText(/Search/), { target: { value: 'nothing-like-it' } })
    await waitFor(() => expect(screen.queryByText('Shop')).toBeNull())
  })

  it('asks for a username and website only for passwords', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    openAddSecret()
    await screen.findByLabelText('Username')
    expect(screen.getByLabelText('Website')).toBeTruthy()
    for (const type of ['API key', 'Note']) {
      fireEvent.click(screen.getByRole('radio', { name: type }))
      expect(screen.queryByLabelText('Username')).toBeNull()
      expect(screen.queryByLabelText('Website')).toBeNull()
    }
  })

  it('keeps the username and website when editing other things, and removes them when cleared', async () => {
    const vault = seedVault({
      lenses: [fakeLens('l1', 'Alpha', { items: [{ id: 's1', label: 'Shop', type: 'password', value: 'pw', username: 'me', url: 'https://a' }] })],
    })
    await unlock()
    await openLens('Alpha')
    fireEvent.click(screen.getByRole('button', { name: 'Edit Shop' }))
    expect(((await screen.findByLabelText('Username')) as HTMLInputElement).value).toBe('me')
    expect((screen.getByLabelText('Website') as HTMLInputElement).value).toBe('https://a')
    fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'Shop 2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('Shop 2')
    expect(lens(vault, 'Alpha').items[0]).toMatchObject({ label: 'Shop 2', username: 'me', url: 'https://a', value: 'pw' })

    fireEvent.click(screen.getByRole('button', { name: 'Edit Shop 2' }))
    fireEvent.change(await screen.findByLabelText('Website'), { target: { value: '  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(lens(vault, 'Alpha').items[0].url).toBeUndefined())
    expect(lens(vault, 'Alpha').items[0].username).toBe('me')
  })

  it('copies a username or website from the row\'s menu, through Rust', async () => {
    const vault = seedVault({
      lenses: [
        fakeLens('l1', 'Alpha', {
          items: [
            { id: 's1', label: 'Shop', type: 'password', value: 'pw', username: 'me', url: 'https://a' },
            { id: 's2', label: 'Plain', type: 'password', value: 'pw2' },
          ],
        }),
      ],
    })
    await unlock()
    await openLens('Alpha')
    // A secret with neither has no menu.
    expect(screen.queryByRole('button', { name: 'More for Plain' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'More for Shop' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy username' }))
    await screen.findByText('Username copied')
    fireEvent.click(screen.getByRole('button', { name: 'More for Shop' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy website' }))
    await screen.findByText('Website copied')
    expect(vault.clipboard).toEqual(['me', 'https://a'])
  })

  it('refuses a username that is too long before saving', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    openAddSecret()
    fireEvent.change(await screen.findByPlaceholderText('What is this for?'), { target: { value: 'Long' } })
    fireEvent.change(screen.getByPlaceholderText('Paste or type the secret here…'), { target: { value: 'pw' } })
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'x'.repeat(257) } })
    await screen.findByText('A username can be up to 256 characters.')
    expect((screen.getByRole('button', { name: 'Add secret' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'x'.repeat(256) } })
    expect((screen.getByRole('button', { name: 'Add secret' }) as HTMLButtonElement).disabled).toBe(false)
    expect(vault.calls).not.toContain('addItem')
  })

  it('renames a Lens from its menu', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    fireEvent.click(screen.getByRole('button', { name: 'Lens actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename Lens' }))
    const name = (await screen.findByLabelText('Name')) as HTMLInputElement
    expect(name.value).toBe('Alpha')
    fireEvent.change(name, { target: { value: '  Banking  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await screen.findByRole('heading', { name: 'Banking', level: 1 })
    expect(lensNames(vault.lenses)).toEqual(['Banking'])
  })

  it('deletes a secret, after asking', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    fireEvent.click(screen.getByRole('button', { name: 'Delete Alpha secret' }))
    // It asks first, as well as offering Undo after.
    expect(vault.calls).not.toContain('deleteItem')
    fireEvent.click(await screen.findByRole('button', { name: 'Delete secret' }))

    await waitFor(() => expect(lens(vault, 'Alpha').items).toEqual([]))
    expect(screen.queryByText('Alpha secret')).toBeNull()
  })

  async function deleteAlphaSecret() {
    fireEvent.click(screen.getByRole('button', { name: 'Delete Alpha secret' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete secret' }))
    await screen.findByText('Secret deleted')
  }

  it('puts a deleted secret back with Undo', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    const before = lens(vault, 'Alpha').items.map((i) => ({ ...i }))
    await unlock()
    await openLens('Alpha')
    await deleteAlphaSecret()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))

    await screen.findByText('Alpha secret restored')
    expect(screen.getByText('Alpha secret')).toBeTruthy()
    expect(lens(vault, 'Alpha').items).toEqual(before)
  })

  it('offers Undo for 10 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
      await unlock()
      await openLens('Alpha')
      await deleteAlphaSecret()
      // The bar along the bottom counts the 10 seconds down.
      expect(document.querySelector('[style*="still-countdown 10s"]')).not.toBeNull()
      act(() => vi.advanceTimersByTime(9_000))
      expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
      act(() => vi.advanceTimersByTime(1_000))
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('says when Undo fails, and the secret stays deleted', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    await deleteAlphaSecret()
    vault.failChanges = true
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))

    await screen.findByText("Couldn't restore Alpha secret. It stays deleted.")
    expect(lens(vault, 'Alpha').items).toEqual([])
  })
})

describe('search', () => {
  it('finds secrets across Lenses by label, and works from the results', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha'), fakeLens('l2', 'Beta')] })
    await unlock()
    fireEvent.change(screen.getByLabelText('Search secrets'), { target: { value: 'beta SEC' } })

    await screen.findByRole('heading', { name: 'Search', level: 1 })
    expect(screen.getByText('1 secret in 1 Lens')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Reveal Alpha secret' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reveal Beta secret' }))
    await screen.findByText('value-of-l2')
  })

  it('says what it searches when nothing matches, and Escape clears it', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    const field = screen.getByLabelText('Search secrets')
    fireEvent.change(field, { target: { value: 'value-of' } })
    // Values are never searched, even the right one.
    await screen.findByText('Nothing matches “value-of”')
    expect(screen.getByText(/Values stay encrypted, so they aren’t searched\./)).toBeTruthy()

    fireEvent.keyDown(field, { key: 'Escape' })
    await screen.findByRole('heading', { name: 'Alpha', level: 1 })
  })

  it('moves to the search field on ⌘F', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    // The shortcuts are attached by the same effect as the auto-lock listener.
    await waitFor(() => expect(autoLock.fire).toBeDefined())
    fireEvent.keyDown(window, { key: 'f', metaKey: true })
    expect(document.activeElement).toBe(screen.getByLabelText('Search secrets'))
  })
})

describe('failed saves (B5)', () => {
  it('shows an error when a secret can\'t be saved, and shows nothing new', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openLens('Alpha')
    vault.failChanges = true
    await addSecret('Unsaved', 'v')

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain("Couldn't save the secret. Nothing was changed."))
    expect(screen.queryByText('Unsaved')).toBeNull()

    vault.failChanges = false
    fireEvent.click(await screen.findByRole('button', { name: 'Add secret' }))
    await screen.findByText('Unsaved')
  })

  it('keeps a Lens where it was when forgetting it can\'t be saved', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Keep'), fakeLens('l2', 'Drop')] })
    await unlock()
    await openLens('Drop')
    vault.failChanges = true
    await forgetOpenLens()

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain("Couldn't save that change. Nothing was changed."))
    expect(screen.getAllByText('Drop').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: /^Archive/ }).textContent).not.toMatch(/1/)
  })
})

describe('forgetting a Lens', () => {
  it('moves it to the Archive', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Keep'), fakeLens('l2', 'Drop')] })
    await unlock()
    await openLens('Drop')
    await forgetOpenLens()

    await screen.findByText('Drop moved to Archive')
    expect(lensNames(vault.bin)).toEqual(['Drop'])
    await openArchive()
    await screen.findByText('Drop')
  })

  it('shows the empty state when the only Lens is forgotten', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Solo')] })
    await unlock()
    await openLens('Solo')
    await forgetOpenLens()

    await screen.findByText('No Lenses yet')
  })
})

describe('the Archive', () => {
  it('deletes a Lens for good, after asking', async () => {
    const vault = seedVault({
      lenses: [fakeLens('l1', 'Keep')],
      bin: [fakeLens('b1', 'Gone', { deletedAt: new Date().toISOString() })],
    })
    await unlock()
    await openArchive()
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Gone now' }))
    // Deleting for good can't be undone, so it asks first.
    expect(vault.calls).not.toContain('deleteLensForever')
    fireEvent.click(await screen.findByRole('button', { name: 'Delete forever' }))

    await screen.findByText('Archive is empty')
    expect(vault.bin).toEqual([])
  })

  it('restores a Lens', async () => {
    const vault = seedVault({
      lenses: [fakeLens('l1', 'Keep')],
      bin: [fakeLens('b1', 'Back', { deletedAt: new Date().toISOString() }), fakeLens('b2', 'Stays', { deletedAt: new Date().toISOString() })],
    })
    await unlock()
    await openArchive()
    fireEvent.click(await screen.findByRole('button', { name: 'Restore Back' }))

    await screen.findByText('Back restored')
    expect(lensNames(vault.lenses)).toEqual(['Back', 'Keep'])
    expect(lensNames(vault.bin)).toEqual(['Stays'])
  })

  it('shows how many days an archived Lens has left', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Keep')], bin: [fakeLens('b1', 'Old', { deletedAt: new Date(Date.now() - 5 * DAY).toISOString() })] })
    await unlock()
    await openArchive()
    await screen.findByText('Old')
    expect(screen.getByText(/2 days/)).toBeTruthy()
  })

  it('says a Lens whose date could not be read is kept until deleted', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Keep')], bin: [fakeLens('b1', 'Undated', { deletedAt: 'yesterday' })] })
    await unlock()
    await openArchive()
    await screen.findByText('Undated')
    expect(screen.getByText('Kept until you delete it')).toBeTruthy()
    expect(screen.queryByText(/days? left/)).toBeNull()
  })
})

describe('Lenses that cannot be opened (B2)', () => {
  it('says how many could not be opened, and still saves new Lenses', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Good'), fakeLens('l2', 'Broken', { unreadable: true })] })
    await unlock()

    await screen.findByText("1 Lens couldn't be opened. It's kept safe and unchanged.")
    expect(screen.queryByText('Broken')).toBeNull()
    await createLens('New')
    await screen.findByRole('heading', { name: 'New', level: 1 })
    expect(lensNames(vault.lenses)).toEqual(['New', 'Good', 'Broken'])
  })
})

describe('creating a vault (B4)', () => {
  async function createVault(password: string) {
    render(createElement(StillHome))
    fireEvent.change(await screen.findByLabelText('Master password'), { target: { value: password } })
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: password } })
    fireEvent.click(screen.getByRole('button', { name: 'Create vault' }))
    await screen.findByRole('button', { name: /^Archive/ })
  }

  it('refuses a new master password made only of spaces', async () => {
    const vault = freshInstall()
    render(createElement(StillHome))
    fireEvent.change(await screen.findByLabelText('Master password'), { target: { value: '          ' } })
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: '          ' } })
    // Said as soon as it's typed, and the button stays disabled.
    await screen.findByText("A password can't be only spaces.")
    const create = screen.getByRole('button', { name: 'Create vault' }) as HTMLButtonElement
    expect(create.disabled).toBe(true)
    fireEvent.click(create)
    expect(vault.calls).not.toContain('create')
  })

  it('creates a vault and its first Lens on a clean install', async () => {
    const vault = freshInstall()
    await createVault('new-password-1')
    await createLens('Fresh')

    await screen.findByRole('heading', { name: 'Fresh', level: 1 })
    expect(vault.password).toBe('new-password-1')
    expect(lensNames(vault.lenses)).toEqual(['Fresh'])
  })

  it('suggests a passphrase for a new vault, shown in full, and creates the vault with it', async () => {
    const vault = freshInstall()
    render(createElement(StillHome))
    fireEvent.click(await screen.findByRole('button', { name: 'Suggest a passphrase' }))
    const phrase = await screen.findByTestId('suggested-passphrase')
    expect(phrase.textContent).toBe('word10-word11-word12-word13-word14')
    // Both fields hold it, masked; the box shows it to write down.
    expect((screen.getByLabelText('Master password') as HTMLInputElement).value).toBe(phrase.textContent)
    expect((screen.getByLabelText('Confirm password') as HTMLInputElement).value).toBe(phrase.textContent)

    // Another word count, and another phrase.
    fireEvent.click(screen.getByRole('radio', { name: '7' }))
    await waitFor(() => expect(screen.getByTestId('suggested-passphrase').textContent?.split('-')).toHaveLength(7))
    fireEvent.click(screen.getByRole('button', { name: 'Another' }))
    await waitFor(() => expect(screen.getByTestId('suggested-passphrase').textContent).toMatch(/^word3/))
    const chosen = screen.getByTestId('suggested-passphrase').textContent

    fireEvent.click(screen.getByRole('button', { name: 'Create vault' }))
    await waitFor(() => expect(vault.password).toBe(chosen))
  })

  it('stops showing the passphrase once the password is changed by hand', async () => {
    freshInstall()
    render(createElement(StillHome))
    fireEvent.click(await screen.findByRole('button', { name: 'Suggest a passphrase' }))
    await screen.findByTestId('suggested-passphrase')
    fireEvent.change(screen.getByLabelText('Master password'), { target: { value: 'my-own-choice' } })
    expect(screen.queryByTestId('suggested-passphrase')).toBeNull()
    expect(screen.getByRole('button', { name: 'Suggest a passphrase' })).toBeTruthy()
  })

  it('rates a typed master password once typing pauses, with advice', async () => {
    const vault = freshInstall()
    render(createElement(StillHome))
    fireEvent.change(await screen.findByLabelText('Master password'), { target: { value: 'password' } })
    await screen.findByText('Weak')
    screen.getByText('This is a commonly used password.')
    fireEvent.change(screen.getByLabelText('Master password'), { target: { value: 'a much longer passphrase here' } })
    await screen.findByText('Strong')
    // Only the last text was rated after the pause, not every keystroke.
    expect(vault.calls.filter((c) => c === 'ratePassword')).toHaveLength(2)
  })

  it('stays locked when a Lock lands while the vault is being created', async () => {
    const vault = freshInstall()
    vault.lockDuringCreate = true
    render(createElement(StillHome))
    fireEvent.change(await screen.findByLabelText('Master password'), { target: { value: 'new-password-1' } })
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'new-password-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create vault' }))

    await screen.findByPlaceholderText('Master password')
    expect(screen.queryByRole('button', { name: /^Archive/ })).toBeNull()
    await enterPassword('new-password-1')
    await screen.findByRole('button', { name: /^Archive/ })
  })

  it('offers to create a vault if start-up couldn\'t tell there was none', async () => {
    const vault = freshInstall()
    vault.failState = true
    render(createElement(StillHome))
    await screen.findByPlaceholderText('Master password')
    vault.failState = false
    await enterPassword('anything')

    await screen.findByLabelText('Confirm password')
  })

  it('offers the recovery screen if start-up couldn\'t tell the data was orphaned', async () => {
    const vault = freshInstall()
    vault.orphaned = true
    vault.failState = true
    render(createElement(StillHome))
    await screen.findByPlaceholderText('Master password')
    vault.failState = false
    await enterPassword('anything')

    await screen.findByText("Still found data it can't open")
    expect(screen.queryByLabelText('Master password')).toBeNull()
  })

  it('explains an unreadable file if start-up couldn\'t tell', async () => {
    const vault = freshInstall()
    vault.unreadableFile = true
    vault.failState = true
    render(createElement(StillHome))
    await screen.findByPlaceholderText('Master password')
    vault.failState = false
    await enterPassword('anything')

    await screen.findByText("Still can't read its vault file")
    expect(screen.queryByLabelText('Master password')).toBeNull()
  })

  it('shows the recovery screen for data it can\'t open, and changes nothing', async () => {
    const vault = freshInstall()
    vault.orphaned = true
    render(createElement(StillHome))

    await screen.findByText("Still found data it can't open")
    expect(screen.queryByLabelText('Master password')).toBeNull()
    expect(vault.calls).toEqual(['lock', 'state'])
  })

  it('changes nothing if the user cancels setting the data aside', async () => {
    const vault = freshInstall()
    vault.orphaned = true
    render(createElement(StillHome))
    fireEvent.click(await screen.findByRole('button', { name: 'Set the old data aside…' }))
    await screen.findByText('Set the old data aside?')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    await screen.findByText("Still found data it can't open")
    expect(vault.calls).toEqual(['lock', 'state'])
  })

  it('sets the old data aside after confirmation, then starts a new vault', async () => {
    const vault = freshInstall()
    vault.orphaned = true
    render(createElement(StillHome))
    fireEvent.click(await screen.findByRole('button', { name: 'Set the old data aside…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Set aside and start fresh' }))

    await screen.findByLabelText('Master password')
    expect(vault.setAsides).toHaveLength(1)
    fireEvent.change(screen.getByLabelText('Master password'), { target: { value: 'new-password-1' } })
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'new-password-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create vault' }))
    await screen.findByRole('button', { name: /^Archive/ })
    await createLens('Fresh')

    await screen.findByRole('heading', { name: 'Fresh', level: 1 })
    expect(vault.calls.filter((c) => c === 'setAside' || c === 'create')).toEqual(['setAside', 'create'])
  })
})

describe('changing the master password', () => {
  const NEW_PASSWORD = 'new-password-2'

  async function openChangePassword() {
    fireEvent.click(screen.getByRole('button', { name: 'Vault actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Change master password…' }))
    await screen.findByRole('dialog', { name: 'Change master password' })
  }

  function fill(current: string, next: string, confirm = next) {
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: current } })
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: next } })
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: confirm } })
  }

  const submit = () => screen.getByRole('button', { name: 'Change password' }) as HTMLButtonElement

  it('changes it from the vault menu, with stronger settings when chosen', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    await unlock()
    await openChangePassword()
    fill(PASSWORD, NEW_PASSWORD)
    fireEvent.click(screen.getByRole('radio', { name: 'Stronger' }))
    fireEvent.click(submit())

    await screen.findByText('Master password changed')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(vault.strengths).toEqual(['stronger'])
    // Only the new password opens it now.
    fireEvent.click(screen.getByRole('button', { name: /^Lock/ }))
    await enterPassword(PASSWORD)
    await screen.findByText('Incorrect password. Try again.')
    await enterPassword(NEW_PASSWORD)
    await screen.findByRole('button', { name: /^Archive/ })
  })

  it('suggests a passphrase for the new password too', async () => {
    const vault = seedVault()
    await unlock()
    await openChangePassword()
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: PASSWORD } })
    fireEvent.click(screen.getByRole('button', { name: 'Suggest a passphrase' }))
    const phrase = (await screen.findByTestId('suggested-passphrase')).textContent
    expect((screen.getByLabelText('New password') as HTMLInputElement).value).toBe(phrase)
    expect((screen.getByLabelText('Confirm new password') as HTMLInputElement).value).toBe(phrase)
    fireEvent.click(submit())
    await screen.findByText('Master password changed')
    expect(vault.password).toBe(phrase)
  })

  it('allows the change only once the new password follows the rules and is confirmed', async () => {
    const vault = seedVault()
    await unlock()
    await openChangePassword()
    fill(PASSWORD, 'short')
    expect(submit().disabled).toBe(true)
    fill(PASSWORD, '          ')
    expect(screen.getByText("A password can't be only spaces.")).toBeTruthy()
    expect(submit().disabled).toBe(true)
    fill(PASSWORD, NEW_PASSWORD, 'new-password-3')
    expect(screen.getByText("The passwords don't match.")).toBeTruthy()
    expect(submit().disabled).toBe(true)
    fill('', NEW_PASSWORD)
    expect(submit().disabled).toBe(true)
    fill(PASSWORD, NEW_PASSWORD)
    expect(submit().disabled).toBe(false)
    expect(vault.calls).not.toContain('changePassword')
  })

  it('says when the current password is wrong, and changes nothing', async () => {
    const vault = seedVault()
    await unlock()
    await openChangePassword()
    fill('not-the-password', NEW_PASSWORD)
    fireEvent.click(submit())

    await screen.findByText('Incorrect password.')
    expect(screen.getByRole('dialog', { name: 'Change master password' })).toBeTruthy()
    expect(vault.strengths).toEqual([])
  })

  it('asks to upgrade an old-format vault first', async () => {
    const vault = seedVault()
    vault.oldFormat = true
    await unlock()
    await openChangePassword()
    fill(PASSWORD, NEW_PASSWORD)
    fireEvent.click(submit())

    await screen.findByText(/Your vault is still in the old format/)
    expect(vault.strengths).toEqual([])
  })

  it('names older copies that still open with the old password', async () => {
    const vault = seedVault()
    vault.olderCopies = ['vault-v1.json']
    await unlock()
    await openChangePassword()
    fill(PASSWORD, NEW_PASSWORD)
    fireEvent.click(submit())

    await screen.findByRole('dialog', { name: 'Master password changed' })
    expect(screen.getByText('vault-v1.json')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('closes when the vault locks', async () => {
    seedVault()
    await unlock()
    await openChangePassword()
    fireEvent.keyDown(window, { key: 'l', metaKey: true })
    await screen.findByPlaceholderText('Master password')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('backups', () => {
  const vaultMenu = (item: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Vault actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: item }))
  }

  it('saves a backup from the vault menu, and says nothing if the dialog is cancelled', async () => {
    const vault = seedVault()
    await unlock()
    vaultMenu('Save a backup…')
    await screen.findByText('Backup saved as Still backup 2026-11-08.json')

    vault.backupSavedAs = null
    vaultMenu('Save a backup…')
    await waitFor(() => expect(vault.calls.filter((c) => c === 'backupSave')).toHaveLength(2))
    expect(screen.queryAllByText(/Backup saved/).length).toBeLessThanOrEqual(1)
  })

  it('restores a backup after checking its password, then locks', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Current')] })
    vault.backupChosen = {
      name: 'Still backup 2026-11-01.json',
      modifiedAt: Date.now() - 7 * DAY,
      password: 'backup-pass-1',
      summary: { lenses: 1, secrets: 1, archived: 0 },
      lenses: [fakeLens('b1', 'From backup')],
    }
    await unlock()
    vaultMenu('Restore from a backup…')
    const field = await screen.findByLabelText("The backup's password")
    expect(screen.getByText(/Still backup 2026-11-01.json, saved .*7 days ago/)).toBeTruthy()

    fireEvent.change(field, { target: { value: 'wrong' } })
    fireEvent.click(screen.getByRole('button', { name: 'Check backup' }))
    await screen.findByText('Incorrect password for this backup.')
    expect(vault.calls).not.toContain('restoreConfirm')

    fireEvent.change(screen.getByLabelText("The backup's password"), { target: { value: 'backup-pass-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Check backup' }))
    await screen.findByText('This backup holds 1 Lens with 1 secret.')
    fireEvent.click(screen.getByRole('button', { name: 'Replace my vault' }))

    await screen.findByText("Backup restored. Unlock it with the backup's password.")
    await enterPassword('backup-pass-1')
    await screen.findAllByText('From backup')
    expect(screen.queryByText('Current')).toBeNull()
  })

  it('says when the chosen file is not a Still backup', async () => {
    const vault = seedVault()
    vault.backupChosen = 'not-a-vault'
    await unlock()
    vaultMenu('Restore from a backup…')
    await screen.findByText("That file isn't a Still backup.")
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('refuses a backup that asks for more than Still ever uses', async () => {
    const vault = seedVault()
    vault.backupChosen = 'too-costly'
    await unlock()
    vaultMenu('Restore from a backup…')
    await screen.findByText("That backup needs more memory or time to open than Still ever uses, so it won't be opened.")
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(vault.calls).not.toContain('restoreCheck')
  })

  it('lists kept copies and moves one to the Trash after asking', async () => {
    const vault = seedVault()
    vault.kept = [
      { name: 'vault-v1.json', modifiedAt: Date.now() - 30 * DAY, size: 2729 },
      { name: 'vault-bak.json', modifiedAt: Date.now() - 20 * DAY, size: 5943 },
    ]
    await unlock()
    vaultMenu('Kept copies…')
    await screen.findByText('vault-v1.json')
    expect(screen.getByText(/Lens names and labels in it are readable/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Move vault-v1.json to the Trash' }))
    await screen.findByText('Move vault-v1.json to the Trash?')
    expect(vault.calls).not.toContain('keptTrash')
    fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }))

    await waitFor(() => expect(screen.queryByText('vault-v1.json')).toBeNull())
    expect(screen.getByText('vault-bak.json')).toBeTruthy()
    expect(vault.kept.map((k) => k.name)).toEqual(['vault-bak.json'])
  })
})

describe('PIN (B6)', () => {
  it('offers no PIN when creating a vault', async () => {
    freshInstall()
    render(createElement(StillHome))
    await screen.findByLabelText('Master password')

    expect(screen.queryByRole('button', { name: 'Add PIN' })).toBeNull()
  })

  it('offers no PIN on the unlock screen', async () => {
    seedVault({ lenses: [fakeLens('l1', 'Alpha')] })
    render(createElement(StillHome))
    await screen.findByPlaceholderText('Master password')

    expect(screen.queryByRole('button', { name: 'Use PIN instead' })).toBeNull()
  })
})

describe('CSV import', () => {
  const vaultMenu = (item: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Vault actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: item }))
  }
  const row = (label: string, extra: Partial<ImportRow> = {}): ImportRow => ({
    label,
    type: 'password',
    username: '',
    url: '',
    folder: '',
    hasNotes: false,
    duplicate: false,
    ...extra,
  })

  function chromeExport(vault: FakeVault) {
    vault.importFile = {
      name: 'Chrome Passwords.csv',
      preview: {
        source: 'chrome',
        rows: [
          row('Mail', { username: 'ana', url: 'https://www.mail.example/login', hasNotes: true }),
          row('Shop', { username: 'ana', url: 'https://shop.example' }),
        ],
        skipped: [{ line: 4, label: 'Passkey site', reason: 'no-password' }],
        oneTimeCodes: 0,
      },
      values: ['mail-pw', 'shop-pw'],
      notes: ['recovery codes', undefined],
    }
  }

  it('imports an export into a new Lens, then offers to move the file to the Trash', async () => {
    const vault = seedVault({ lenses: [fakeLens('l1', 'Old')] })
    chromeExport(vault)
    await unlock()
    vaultMenu('Import from a CSV file…')
    await screen.findByRole('heading', { name: 'Import from Chrome' })
    screen.getByText('2 passwords and 1 note will be imported.')
    screen.getByText('The notes on 1 password become notes of their own, next to it.')
    screen.getByText('1 entry has no password, so it isn’t imported.')
    screen.getByText('ana · mail.example')
    expect((screen.getByLabelText('Lens name') as HTMLInputElement).value).toBe('Imported from Chrome')

    fireEvent.click(screen.getByRole('button', { name: 'Import 3 secrets' }))
    await screen.findByText('3 secrets added to Imported from Chrome.')
    expect(lensNames(vault.lenses)).toEqual(['Imported from Chrome', 'Old'])
    expect(lens(vault, 'Imported from Chrome').items.map((i) => [i.label, i.value])).toEqual([
      ['Mail', 'mail-pw'],
      ['Mail (notes)', 'recovery codes'],
      ['Shop', 'shop-pw'],
    ])

    fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }))
    await screen.findByText('Chrome Passwords.csv moved to the Trash.')
    expect(vault.importTrashed).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    // The new Lens is open.
    await screen.findByRole('heading', { name: 'Imported from Chrome' })
  })

  it('skips duplicates unless asked, and can make a Lens per folder', async () => {
    const vault = seedVault()
    vault.importFile = {
      name: 'bitwarden.csv',
      preview: {
        source: 'bitwarden',
        rows: [
          row('Mail', { folder: 'Work', duplicate: true }),
          row('Chat', { folder: 'Work' }),
          row('Wi-Fi', { type: 'note' }),
        ],
        skipped: [],
        oneTimeCodes: 1,
      },
      values: ['a', 'b', 'c'],
    }
    await unlock()
    vaultMenu('Import from a CSV file…')
    await screen.findByText('1 entry has a one-time-code secret. Still doesn’t keep those: keep them in your authenticator app.')
    screen.getByText('Duplicate, skipped')
    screen.getByRole('button', { name: 'Import 2 secrets' })
    fireEvent.click(screen.getByRole('radio', { name: 'Import them too' }))
    screen.getByRole('button', { name: 'Import 3 secrets' })
    fireEvent.click(screen.getByRole('radio', { name: 'Skip them' }))

    fireEvent.click(screen.getByRole('radio', { name: 'A Lens per folder (1)' }))
    screen.getByLabelText('Lens for entries without a folder')
    fireEvent.click(screen.getByRole('button', { name: 'Import 2 secrets' }))
    await screen.findByText('2 secrets added to 2 new Lenses.')
    expect(lensNames(vault.lenses)).toEqual(['Work', 'Imported from Bitwarden'])
    expect(lens(vault, 'Work').items.map((i) => i.label)).toEqual(['Chat'])

    fireEvent.click(screen.getByRole('button', { name: 'Keep the file' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(vault.importTrashed).toBe(false)
  })

  it('needs a name for the new Lens', async () => {
    const vault = seedVault()
    chromeExport(vault)
    await unlock()
    vaultMenu('Import from a CSV file…')
    fireEvent.change(await screen.findByLabelText('Lens name'), { target: { value: '  ' } })
    expect((screen.getByRole('button', { name: 'Import 3 secrets' }) as HTMLButtonElement).disabled).toBe(true)
    screen.getByText('Give the new Lens a name.')
  })

  it('cancel drops the export, and so does lock', async () => {
    const vault = seedVault()
    chromeExport(vault)
    await unlock()
    vaultMenu('Import from a CSV file…')
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(vault.calls).toContain('importCancel'))
    expect(vault.importStaged).toBe(false)
    expect(vault.lenses).toEqual([])

    vaultMenu('Import from a CSV file…')
    await screen.findByRole('heading', { name: 'Import from Chrome' })
    fireEvent.keyDown(document, { key: 'l', metaKey: true })
    await screen.findByPlaceholderText('Master password')
    expect(vault.importStaged).toBe(false)
    await enterPassword()
    await screen.findByRole('button', { name: /^Archive/ })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says why a file can’t be imported', async () => {
    const vault = seedVault()
    vault.importFile = 'unknown-format'
    await unlock()
    vaultMenu('Import from a CSV file…')
    await screen.findByText(/Still can’t read this file\. It imports CSV exports from Apple Passwords/)
    expect(screen.queryByRole('dialog')).toBeNull()

    vault.importFile = null
    vaultMenu('Import from a CSV file…')
    await waitFor(() => expect(vault.calls.filter((c) => c === 'importChoose')).toHaveLength(2))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
