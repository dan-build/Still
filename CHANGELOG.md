# Changelog

All notable changes to Still are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.13.1] - 2027-01-01

### Security

- **A backup can't ask for more work than Still ever does.** A backup's file records the settings its password step runs with, and Still ran whatever it found (up to 16 passes over 4 GiB of memory) once you typed the backup's password, which could freeze a Mac with little memory, and kept those settings if you restored it. Still now refuses, as soon as you choose the file, a backup that asks for more than Still itself ever writes (8 passes over 1 GiB, the "Stronger" setting), before any password step. Every backup Still has made still restores, and your vault file opens as before.

## [0.13.0] - 2026-12-31

### Added

- **Import from another password manager.** "Import from a CSV file…" in the vault menu reads a CSV export from Apple Passwords, Chrome (and Edge or Brave), Firefox, Bitwarden, 1Password, KeePassXC, LastPass or Proton Pass, told apart by its header row. Before anything is saved, you see what will be imported: every entry's label, username and website (never its password), which look like secrets you already have (skipped unless you choose to import them too) and which can't be imported and why (no password, a card or identity, or a field over Still's limits). The entries go into one new Lens, or one per folder, in a single save. A password's notes become a note of its own next to it, since passwords have no notes field yet; one-time-code secrets aren't imported. Afterwards Still offers to move the file, which holds every password in plain text, to the Trash. Only Still's Rust code reads the file; cancelling, or the vault locking, drops what it read.

### Fixed

- **Moving a file to the Trash no longer needs permission to control Finder.** On macOS, Still asked Finder to delete a kept copy through a script, which fails without macOS's Automation permission and starts another process. It now uses the system's own move-to-Trash call, for kept copies and for an imported CSV file.

### Security

- **Development tool updates for new advisories.** Vite 8.4.6 (a critical advisory for a dev server exposed to the network; Still's only listens on your own machine), `ws` 8.23.4 (inside happy-dom), `js-yaml` 4.3.3, `minimatch`, `semver` and `@isaacs/nonrecursive-glob-match`. None of them is in the app. Vite builds the app's page: the newer version minifies the JavaScript slightly differently, and the CSS and fonts come out byte for byte the same.

## [0.12.3] - 2026-12-07

### Security

- **A crafted file can no longer crash Still** (serde_json 1.0.157, RUSTSEC-2026-0650). JSON nested through a special key that serde_json reserves internally slipped past its nesting limit and overflowed the stack. Tauri turns on the serde_json feature behind that key, so a file made this way (chosen as a backup to restore, or put in place of the vault file) closed Still while it was being read. Nothing was read, changed or leaked, and a restore never replaces the vault before you confirm it. A test now feeds such a file to the vault file and list readers. The update also fixes the second serde_json advisory of the same day (RUSTSEC-2026-0649), which Still's own code doesn't use.
- **Development tool updates for new advisories.** `cross-spawn` 7.1.2 (inside ESLint), `ws` 8.23.1 (inside happy-dom, which runs the UI tests) and typescript-eslint 8.75.0 (for a `minimatch` advisory). These only run while building and testing Still; none of them is in the app, which has no network code and starts no processes through Node.

## [0.12.2] - 2026-11-29

### Fixed

- **The Words picker** in the passphrase box no longer squeezes its numbers together.

### Security

- **Verifiable releases.** Each release's disk image and `SHA256SUMS.txt` now carry a signed build-provenance attestation, which shows they were built by this repository's release workflow from the tagged source: check one with `gh attestation verify <file> --repo dan-build/Still`. Release builds no longer use any build cache, the CI machines are pinned to exact images, and the workflows themselves are linted for security problems on every change.
- **Every file parser is now property-tested**, and the parsers in still-core can also be fuzzed (`fuzz/`): random input and changed copies of real vaults never crash Still, and a changed or tampered vault file never opens as a valid one. This found that opening a v2 vault's wrapped key didn't check its version byte itself; reading the file already refused any other version first, so no vault was affected, and it's now checked in both places.

## [0.12.1] - 2026-11-25

### Security

- **Dependency updates for new advisories.** `cookie` 0.18.3 and `url` 2.5.9, inside Tauri: neither issue was reachable in Still, which uses no cookies and never parses outside URLs. The libsodium build wrapper moves to 1.24.6, whose build script unpacks the signed Windows libsodium archive with zip 9, fixing eight zip advisories; zip never ran inside the app. Still compiles exactly the same libsodium source as before, so encryption and vaults are unchanged.

## [0.12.0] - 2026-11-12

### Added

- **Suggest a passphrase** when you create your vault or change your master password: random words such as `velvet-orbit-candle-harbor-mosaic`, shown in full so you can write them down. Choose 4 to 8 words (5 by default, about 64 bits) or ask for another. The words come from the EFF's long word list, built into the app, and are picked with the same random source as Still's encryption keys.
- **A strength meter** for a master password you type yourself, from Weak to Strong, with a hint such as "This is a commonly used password". It uses zxcvbn, which spots common passwords, names, dates and keyboard patterns. It's advice only: the rules for what's accepted are unchanged.

## [0.11.0] - 2026-11-09

### Added

- **A username and website on passwords.** Add secret and Edit secret have two optional fields for passwords. The username shows under the label, and the row's ⋯ menu copies the username or the website; like a copied password, it's cleared from the clipboard after 30 seconds. Search also finds secrets by username and website. Still never opens or fetches anything from a website: it's only text.

### Changed

- **Older versions keep the new fields.** A vault with usernames and websites still opens in v0.6.0 and later, which keep them when they change a secret, but don't show them.

## [0.10.0] - 2026-11-08

### Added

- **Generate a password.** In Add secret and Edit secret, the die button in the value field makes a strong random password, kept masked like a typed one. Choose its length (8 to 64, 20 by default) and which characters it uses: lowercase and uppercase letters, digits and symbols, and whether to leave out look-alikes such as 0 and O. Every chosen kind appears at least once, and Still shows how strong the result is. The options last until Still quits; nothing about them is stored. Passwords come from the same libsodium random generator as Still's encryption keys.

## [0.9.0] - 2026-11-08

### Added

- **Still notices when its vault file was replaced.** If the file in place isn't the one Still saved last (an older copy put back from a backup or another disk, or a changed one), Still asks before opening it, at start-up or when you unlock. It also says when that file has different password settings, so it may be from before you changed your master password and your old password may open it. You can open it anyway or restore from a backup instead. Nothing is deleted either way.

### Changed

- **Still keeps its notes about your vault next to it, in `state.json`,** rather than in the app's web storage: when the vault moved out of web storage, when it was upgraded to the new format, and which file it saved last. The file holds only dates and fingerprints, no keys or secrets. The first start of this version takes the existing notes over, and records the vault file as it finds it.

## [0.8.0] - 2026-11-08

### Added

- **Save a backup** from the vault menu next to Lock, to anywhere you choose: a USB stick, your Documents, cloud storage. A backup is your vault file itself, fully encrypted, and it opens with the master password your vault had when you saved it.
- **Restore from a backup.** Still asks for the backup's password and shows what it holds (and how old it is) before replacing anything, keeps your current vault as a copy, then locks so you unlock the restored vault. It's also offered when Still can't read its vault file.
- **Kept copies.** See the copies Still kept next to your vault, such as the one from before the upgrade to the new format, and move any of them to the Trash, after a confirmation. Still still never removes them by itself.

## [0.7.1] - 2026-11-08

### Added

- **Undo after deleting a secret.** The "Secret deleted" message now has an Undo button for 10 seconds, with a bar along its bottom showing the time left, and Undo puts the secret back exactly as it was, in the same place. Deleting is still saved at once, and Still still asks before deleting; Undo is a second safety net. Only the last deletion can be undone, and locking forgets it.

## [0.7.0] - 2026-11-07

### Added

- **Change your master password.** Open the vault menu next to Lock and choose "Change master password…". Still checks your current password, then locks the same vault with the new one; your Lenses and secrets don't change. A wrong current password, a failed save or a lock part-way through leaves the vault as it was, on the old password.
- **Stronger settings for your password,** chosen when you change it. "Stronger" makes unlocking, and every guess at your password, take about twice as long, using no more memory than before.

### Changed

- **The everyday backup follows the new password.** After a change, `vault.json.bak` is a copy of the new file, so it no longer opens with the old password. Older copies Still kept aside still do; Still lists them after the change, and never deletes them.

## [0.6.3] - 2026-11-07

### Changed

- **Still's window now runs on React 19.** Nothing about how it looks or works changes.
- **Shadows, the dialog backdrop and the sidebar's shading come from the design system's colour tokens,** like everything else, so light and dark mode are defined in one place. They look the same as before.

### Fixed

- **Long notifications are no longer cut off.** A message such as the one about a failed upgrade now wraps onto a second line instead of ending mid-sentence.
- **The search field's outline is easier to see.** It now has the same contrast as every other text field, meeting the WCAG guideline for input borders in both light and dark mode.
- **Search highlights and the Archive's name column match the rest of the app** (the design system's corner radius, and the same column width as secret labels).

## [0.6.2] - 2026-10-20

### Added

- **Still locks as your Mac goes to sleep and when its screen locks.** Before, it locked only after waking, and a locked screen waited for the 5-minute idle lock.
- **Revealed secrets hide themselves** after 30 seconds, the same time a copied secret stays on the clipboard, and as soon as Still's window is minimised or hidden.
- **If your upgraded vault's data is damaged,** Still now offers to put back the copy it kept, as it already did when the file itself couldn't be read. It only ever does this over the damaged file, which it keeps.

### Fixed

- **Changing your Mac's clock no longer delays auto-lock.** Setting the clock back could keep the vault unlocked until the clock caught up.
- **A vault in the old format can't be saved over another vault's file.** If a different vault's file was put in place while one was unlocked (a backup put back, a synced copy), or the file went missing, the next change could have left the lists where no key opens them. The save is now refused, and nothing changes.
- **The rules for a new master password** (at least 8 characters, not only spaces) are now also enforced by the app's Rust code, not only by its window.
- **The app declares macOS 10.15 as its minimum,** matching what the README says.

## [0.6.1] - 2026-10-14

### Fixed

- **A Lens Still can't open can no longer be changed.** A Lens whose key doesn't open is hidden and kept exactly as stored, but the vault's code would still rename, edit, forget or delete one if asked for it by its id. The app never asked, since those ids never reach the window; the vault's code now refuses on its own.
- **The Archive no longer deletes a Lens whose date it can't read.** A forgotten Lens with a missing or damaged date was deleted for good the next time you unlocked. It now stays in the Archive, marked "Kept until you delete it", until you delete it yourself. Still has only ever written dates it can read, so this takes a damaged or hand-edited file.
- **A failed upgrade to the new vault format is tried again only when Still starts again,** instead of on every unlock, where each try made unlocking take about twice as long and showed an error. Your vault stays in the old format, and works as before, until the upgrade succeeds.

## [0.6.0] - 2026-10-13

### Changed

- **Everything in your vault is now encrypted, and any change to the file is detected** (vault format v2). Lens names, secret labels and types, dates and counts were readable in the vault file; now only the Argon2id settings and the file's rough size are. Every part of the file is tied to the rest, so a swapped, edited or spliced value is reported as damaged data instead of being used. The Argon2id settings are recorded in the file, so they can be raised later.
- **Your vault upgrades the first time you unlock it.** It takes a few seconds longer, once, and the previous file is kept as `vault-v1.json`. Nothing about your password or secrets changes. Older versions of Still can't open the upgraded vault; they say so and change nothing.
- **New vaults are created in the new format.**

### Added

- **If an old-format file is put in place of an upgraded vault**, Still asks before opening it: open it as it is, or open and upgrade it.
- **If the vault file can't be opened** (missing, damaged, or from a newer version), Still offers to put back the newest copy it kept. The file it replaces is kept too; nothing is deleted.

### Fixed

- **Readme:** editing, renaming and search are no longer listed as missing.

## [0.5.0] - 2026-10-08

### Changed

- **The vault's rules now run in the app's Rust code.** Saving, the Archive and its 7-day purge, and the checks that keep unreadable data safe moved out of the web page. The page now sees only the names and labels it shows: no encrypted data, no wrapped keys, and a secret's value only while you reveal it. It can't write to the vault file or ask for any other value to be decrypted. Your vault file and its format are unchanged.
- **Starting up is decided in Rust too:** opening your vault file, and the one-time move from versions before v0.2.0. Nothing changes in how it works.

### Fixed

- **Setting old data aside twice within the same millisecond** no longer lets the second copy overwrite the first.

## [0.4.0] - 2026-10-07

### Added

- **Edit a secret.** The pencil on a secret's row changes its label, type or value. The value field starts empty: leave it empty to keep the current secret, so editing a label never puts the secret on screen.
- **Rename a Lens** from the ⋯ menu in its header.
- **Search** with the field at the top of the sidebar, or ⌘F. It finds secrets in every Lens by their labels and Lens names, grouped by Lens, with the usual Reveal, Copy, Edit and Delete. Values stay encrypted and are never searched.

## [0.3.1] - 2026-10-05

### Changed

- **A new app icon** that matches the app: Still's horizon mark on a dark tile, in the Dock, Finder and the app switcher. At the smallest sizes it uses a simpler version of the mark, so it stays clear.

## [0.3.0] - 2026-10-05

### Changed

- **A new design.** Still has its own calm, consistent look, in light and dark: it follows your Mac's appearance setting. It's set in the Geist typeface, bundled with the app, and uses its own set of icons. The accent colour, a quiet indigo, was chosen to stay distinct for people with colour blindness.
- **A sidebar layout.** Your Lenses are listed on the left with their counts, Archive and Lock are at the bottom, and the selected Lens's secrets fill the window. Archive is now a view in the sidebar, showing how many days each forgotten Lens has left.
- **The window's title bar is part of the app,** as in other Mac apps: drag the top strip to move the window, and double-click it to zoom.
- **Deleting a secret, or a Lens in the Archive, now asks first,** because it can't be undone.
- **⌘L locks Still.**
- **Creating a vault tells you about a problem as you type,** such as passwords that don't match, and Return submits it.
- **Copying a secret says which one,** and the message stays while the clipboard's 30 seconds count down.
- **Hidden values always show ten dots,** so a secret's length never shows.

### Fixed

- **Still works fully with the keyboard and screen readers.** Dialogs keep focus inside and give it back when they close, every button has a name, errors are announced, and fields are labelled. When you've turned on Reduce motion, Still keeps its fades but drops movement.

## [0.2.0] - 2026-10-04

### Added

- **Your vault now lives in its own file,** `vault.json` in Still's app data folder (on macOS, `~/Library/Application Support/com.still.app/`). Still moves an existing vault there on first launch, unchanged, and keeps the old copy where it was. Every save is all-or-nothing, so a crash or power cut can't leave a half-saved vault, and the previous version is kept as `vault.json.bak`. Only one copy of Still can use the vault at a time.
- **Copied secrets are cleared from the clipboard after 30 seconds,** and when the vault locks or Still quits, unless you've copied something else since. Copying no longer passes the secret through the app's page, and clipboard-history tools are asked not to record it.
- **Auto-lock.** The vault locks after 5 minutes without activity, and whenever your computer goes to sleep. Still tells you why when it locks itself.

### Changed

- **Don't go back to an older version once this one has opened your vault.** Older versions only see the copy from before the move, so changes made since would seem to vanish. If one does change that old copy, this version says so, and both are kept.
- **Unlocking and creating a vault no longer freeze the window** while the password is checked; the check runs in the background.
- **Still's styles are now built with Tailwind CSS 4.** The app looks the same. Still's window is drawn by your Mac's Safari engine, which must now be **Safari 15.4 or newer**: any Mac on macOS 10.15 or later with Safari updates installed. If Still ever looks unstyled, update Safari.
- **Still's interface is now built with Vite instead of Next.js.** Nothing changes for you: the app looks and works the same, and opens your existing vault.

### Security

- **Encryption keys never enter the app's web page.** All encryption and decryption now happens in Still's Rust code, which holds the keys while the vault is unlocked and wipes them when you lock or quit. The page only sees encrypted data, plus the password you type and the secrets you save or reveal.
- **The app's page no longer contains any cryptography code,** and its security policy allows no `eval` or WebAssembly at all.
- **A build tool with an unfixed security advisory is gone.** Tailwind CSS 3 depended on `braces` (GHSA-vfj7-8cjw-p6xm, no fixed release); Tailwind CSS 4 doesn't. It was only used while building and never shipped in the app.
- **The app now runs under a strict Content Security Policy.** Its page can load only Still's own files, so injected scripts or remote content can't run or phone home.

## [0.1.1] - 2026-09-28

### Fixed

- **Forgetting your only Lens is now saved.** Before, it came back after a restart, both in your Lenses and in the Archive.
- **"Delete forever" and "Restore" on the last Lens in the Archive are now saved,** and so is the 7-day clean-up when it empties the Archive. Before, those Lenses came back after a restart, and deleted data stayed on disk.
- **Lenses that v0.1.0 left in both the list and the Archive** (because of the bug above) are no longer duplicated when you restore or forget them.
- **A Lens that can't be opened is no longer erased.** Before, it was hidden without warning and deleted by your next change. Now it's kept exactly as stored, and Still tells you: "1 Lens couldn't be opened. It's kept safe and unchanged."
- **Still no longer creates a new vault on top of existing Lenses** when the key that opens them is missing. It shows a recovery screen instead. From there you can restore a backup, or set the old data aside (nothing is deleted) and start a new vault.
- **Secrets are stored exactly as typed.** Spaces and line breaks at the start or end of a secret were removed before saving. When a secret starts or ends with them, Still now says so and offers to remove them.
- **A master password made only of spaces now unlocks its vault.** New vaults no longer accept one.
- **A change that can't be saved** (for example, because storage is full) now shows an error instead of looking saved. Nothing is lost when a save fails partway.
- **Revealed secrets keep their spaces and line breaks on screen,** so multi-line notes show as written.
- **Unlock errors now say what happened:** a wrong password, vault data that can't be read, or another failure such as running out of memory. Before, every failure showed "Incorrect password or PIN".

### Changed

- **One download for every Mac.** The macOS app is now a universal build that runs natively on Intel and Apple Silicon. v0.1.0 was Intel-only and ran through Rosetta on Apple Silicon.
- **The app is ad-hoc signed.** It still isn't signed with an Apple Developer ID, so macOS asks you to allow it once.
- **Lock now clears the app's keys from its own memory** and closes the open Lens, instead of only hiding the screen.
- **Secret fields turn off spellcheck and autocorrect.**
- **New Lenses and secrets get random ids.** The old ones were based on the creation time, so two could clash. Existing ids are unchanged.

### Removed

- **The optional PIN.** It was never implemented: setting one had no effect, and "Use PIN instead" could never unlock. Vaults created with a PIN still open with their master password.

### Notes

- **Secrets saved by v0.1.0 lost any spaces or line breaks at the start or end.** Still can't detect or restore those characters, because they were never stored. If a saved secret doesn't work and the real one starts or ends with a space or line break, delete it and add it again.
- **Your vault's format is unchanged.** Vaults from v0.1.0 open as before, and v0.1.0 can still open a vault saved by this version.

## [0.1.0] - 2026-06-12

First public pre-release, for macOS.

### Added

- A master password, derived with Argon2id, protecting an app key.
- Lenses, each with its own encryption key, holding passwords, API keys or tokens, and secure notes, encrypted with XChaCha20-Poly1305 via libsodium.
- An Archive (recycle bin) that keeps forgotten Lenses for 7 days.
- Offline by design: no accounts, servers or telemetry.

[Unreleased]: https://github.com/dan-build/Still/compare/v0.13.1...HEAD
[0.13.1]: https://github.com/dan-build/Still/compare/v0.13.0...v0.13.1
[0.13.0]: https://github.com/dan-build/Still/compare/v0.12.3...v0.13.0
[0.12.3]: https://github.com/dan-build/Still/compare/v0.12.2...v0.12.3
[0.12.2]: https://github.com/dan-build/Still/compare/v0.12.1...v0.12.2
[0.12.1]: https://github.com/dan-build/Still/compare/v0.12.0...v0.12.1
[0.12.0]: https://github.com/dan-build/Still/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/dan-build/Still/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/dan-build/Still/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/dan-build/Still/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/dan-build/Still/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/dan-build/Still/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/dan-build/Still/compare/v0.6.3...v0.7.0
[0.6.3]: https://github.com/dan-build/Still/compare/v0.6.2...v0.6.3
[0.6.2]: https://github.com/dan-build/Still/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/dan-build/Still/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/dan-build/Still/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/dan-build/Still/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/dan-build/Still/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/dan-build/Still/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/dan-build/Still/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/dan-build/Still/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/dan-build/Still/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/dan-build/Still/releases/tag/v0.1.0
