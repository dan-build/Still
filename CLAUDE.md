# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Still is a local-first encrypted secret manager: a Vite + React 19 + Tailwind 4 frontend wrapped in a Tauri v2 desktop shell. There are no accounts, no servers, and no telemetry. All crypto runs on the device, in Rust, via libsodium. The product promise is that nothing leaves the device, so don't add network calls, analytics, or remote dependencies at runtime.

## Commands

```bash
npm install
npm run dev            # Vite dev server on :3000 (browser only; can't unlock, the crypto is in Rust)
npm run build          # Production build to ./dist
npm run tauri:dev      # Desktop app; runs `npm run dev` itself, loads localhost:3000
npm run tauri:build    # Desktop bundle; runs `npm run build` itself, packages ./dist
```

```bash
npm test                     # Vitest, about 15 seconds (no crypto runs in the page's tests)
npx vitest run src/app/App.test.tsx  # one file
npx vitest run -t "copies a secret"  # tests whose name matches
npm run lint                 # ESLint: TypeScript, rules of hooks, jsx-a11y (strict); no warnings allowed
npm run check                # what CI will run: check:web (vitest, lint, tsc -b, vite build) + check:rust (fmt, clippy -D warnings, cargo test)
```

Tests sit next to the code (`src/**/*.test.ts(x)`):
- `app/App.test.tsx`: drives the UI in happy-dom against `src/test/fakeVaultApi.ts`, an in-memory stand-in for the vault commands, and checks what the UI asks of them and shows. `app/StillApp.test.tsx` covers the start-up screens.
- `platform/tauri/vaultApi.test.ts`: the vault commands' names, arguments and error codes, with `invoke` mocked. `platform/tauri/contract.test.ts` reads `src-tauri/src/commands.rs` and the Rust sources: every page call names a real command with exactly its parameters (camelCased, minus `State`/`AppHandle`), every command has a page caller, and every code the page checks for (`code ===`, `reason ===`, `case`, the code unions in `types.ts`/`startup.ts`) is a string Rust sends.
- Rust: `crates/still-core/tests/`: golden vaults, vectors and the session; `behaviour_v1.rs` replays `fixtures/vault-behaviour-v1` (what the TypeScript backend did, step by step) against the Rust backend; `backend_v1.rs` opens every golden vault through the backend; `golden_v2.rs` opens `fixtures/vault-v2` and reproduces its vectors, and opens `fixtures/vault-v2-real` (the throwaway vault as the v0.10.0 release build left it); `fixtures_pinned.rs` checks every fixture file against `fixtures/SHA256SUMS`; `backend_v2.rs` runs the backend on v2 and converts the golden and real v1 vaults. `src-tauri/src/`: the vault file, the commands' state, config and capability guards.

A known bug gets an `it.fails` test (or, in Rust, a test of the right behaviour that fails) first, with a passing sibling that runs the same steps. When you fix it, flip it in the same commit. None are open. Never regenerate or edit the fixtures (or their pins in `fixtures/SHA256SUMS`) to make a test pass. A new fixture gets its pin in the same commit.

## Architecture

**Vite + Tauri.** [vite.config.ts](vite.config.ts) builds [index.html](index.html) and `src/` into `dist/`, which Tauri bundles ([src-tauri/tauri.conf.json](src-tauri/tauri.conf.json)). The app is fully static. The Rust side ([src-tauri/src/lib.rs](src-tauri/src/lib.rs)) runs the vault backend (every rule about stored vault data), holds the unlocked vault's keys, does all the crypto, copies to the clipboard, runs auto-lock and keeps the vault file, behind thirty-seven commands. `console.*` calls are stripped in production builds. Vitest settings live in `vite.config.ts` too.

**Layout** (`@/` is `src/`):
- `src/app/`: the shell (`main.tsx`, `App.tsx`, `StillApp.tsx`, styles); `shell/` holds the sidebar; `lock/` holds the unlock, create-password and recovery screens.
- `src/features/<feature>/{model,ui}`: `vault/model/types.ts` (the vault as the page sees it), `lenses/{model,ui}`, `recycle-bin/ui`.
- `src/shared/ui/`: the shared UI pieces. `Icon.tsx` holds Still's own icon set (16px grid, 1.5px stroke; no icon library) and the `Mark`.
- `src/platform/tauri/`: the only code that calls `invoke`: the vault commands (`vaultApi.ts`), start-up (`startup.ts`, which also reads the old localStorage copy and the two markers versions up to 0.8 kept there, for Rust) and auto-lock (`session.ts`).
- `src/test/`: test helpers.

**CSP.** `tauri.conf.json` sets a strict `csp`: only the app's own files and Tauri's IPC, with `script-src 'self'`: no eval and no WebAssembly. Never bring wasm back into the page: `'wasm-unsafe-eval'` doesn't work on WebKit before Safari 16 (macOS 12), so it would need `'unsafe-eval'`. `scripts/check-dist.mjs` (in `check:web`) fails if the build contains WebAssembly, libsodium, `eval` or `new Function`, or CSS `color-mix()` outside `@supports`. On desktop, `devCsp` is not applied in `tauri dev` (the page loads straight from Vite), so check CSP changes in a `tauri build --debug` bundle, which has the Web Inspector. Inspector console input is exempt from the CSP, so test by injecting a script element rather than calling `eval`. `freezePrototype` is on. Rust tests in `src-tauri/src/lib.rs` allow-list every source, so never add a remote origin. TypeScript is split into `tsconfig.app.json` (no tests, no Node types), `tsconfig.test.json` and `tsconfig.node.json`, all with `noUnusedLocals`/`noUnusedParameters`.

**The page talks only to the vault backend, in Rust.** [crates/still-core/src/vault/backend.rs](crates/still-core/src/vault/backend.rs) holds every rule about stored vault data; [src/platform/tauri/vaultApi.ts](src/platform/tauri/vaultApi.ts) is the page's only door to it.
- The page names Lenses and secrets by id. Each command returns the status and a key-free view (ids, names, labels, types, dates) or an error code. Keys, wrapped keys and encrypted values never reach the page; only the password, a value being saved, and a revealed value pass through it. Copying goes from the backend straight to the clipboard.
- The backend is generic over `Storage` (the vault file, `src-tauri/src/vault.rs`'s `FileStorage`, which reads the file on every operation) and `Keys` (the session's `Unlocked`; tests use a fast password step). It runs one operation at a time behind a mutex, so Lock waits for a change under way. Create and unlock are split into prepare, the Argon2id step (run outside the mutex) and finish; a counter makes a Lock in between win.
- Lists are `serde_json::Value`s (`preserve_order`, `float_roundtrip`), written back exactly as JavaScript's `JSON.stringify` wrote them. A list that couldn't be written back exactly (odd numbers, array-index keys, lone surrogates, deep nesting) is refused as unreadable. `vault/model.rs` holds pure list operations, `vault/time.rs` reads `deletedAt` as `new Date()` does for the ISO format, `vault/format.rs` the v1 shape checks.
- The app tells Rust to lock when it starts, since Rust keeps its keys across a page reload, then asks for the status. While unlocked it reports activity ([session.ts](src/platform/tauri/session.ts), at most every 15 s) and follows Rust's `vault-locked` event.
- [src/app/App.tsx](src/app/App.tsx) holds UI state only: the view, the selected Lens id, modals and toasts.

Backend rules; the tests (and `fixtures/vault-behaviour-v1`) depend on them:
- **Every change is written before it becomes visible,** as one all-or-nothing `Storage::write`. A Lens moving between lists is saved in both lists in that one write.
- **A failed write changes nothing** (`write-failed`).
- **Lenses are kept exactly as stored,** wrapped key and unknown fields included. Unlocking writes nothing but the Archive purge, and a Lens whose key can't be unwrapped is kept unchanged but hidden (`view.unreadable`), and every change to one is refused (`unknown-lens`), as if it didn't exist. Reveal and copy refuse too, as recorded (`crypto-unknown-lens`).
- **A stored list that can't be read blocks unlocking** (`unreadable-data`), because any save would overwrite it.
- **Vault data without its key is orphaned.** `create` refuses to run, and the UI shows the recovery screen (`set_aside` copies everything to `still-set-aside-<time>-` keys first, adding a number if that prefix is taken).
- **Lock clears the lists and drops the keys at once,** and every change refuses while locked.
- **Backups and restore** (v0.8.0): a backup is the v2 vault file itself, written where the user chooses (`Backend::backup_file` only while unlocked, v2, and only if the file on disk is exactly the unlocked vault). Restoring parses the chosen file as v2 (`vault::backup::parse`, which refuses Argon2id settings above what Still writes, `OPS_WRITTEN_MAX` passes or `MEM_MIN` bytes, as `too-costly`, v0.13.1), opens it with its own password (`backup::check`) and only then, on confirm, replaces the vault: allowed while unlocked or when no vault could be unlocked (empty, orphaned, unreadable), never over a locked vault unless its file isn't the one Still saved last (below). The current vault is kept as `vault-before-restore*.json` and its `.bak` as `vault-bak*.json`, and Still locks. Native dialogs come from `rfd` 0.17 (GTK on Linux; 0.17 is the newest on Tauri's gtk-sys 0.18), opened by Rust only; the page never names a path. Kept copies can be moved to the Trash (`trash` 5) one at a time, after a confirmation.
- **A password's username and website** (v0.11.0, approved 2026-11-09; no format version change): optional `username` and `url` strings on the stored secret, plain text inside the encrypted body like its label, and in the view. `Backend::add_item_with` / `update_item_with` take `Details` (trimmed with JavaScript's whitespace; blank, or on a type other than password, means none and the field is removed; over `USERNAME_MAX` 256 or `URL_MAX` 2048 UTF-16 units is `username-too-long` / `url-too-long`); the commands send them as one `details` object (`deny_unknown_fields`) with every add and edit, so the page always sends the ones to keep. `add_item` / `update_item` (no details) keep them as they are, like any field this version doesn't know (`tests/backend_fields.rs`), which every version since v0.5.0 does, so v0.6.0+ keep them. `item_copy_field` copies one of the two through the clipboard guard; `item_field` refuses hidden Lenses and any other field. Never fetch anything for a URL.
- **The password generator** (`password_generate`, v0.10.0; still-core `generate.rs`) is offered in SecretDialog for passwords through `GeneratorContext` (`features/lenses/model/generator.ts`), provided by App while unlocked. Its options live in App's state until Still quits; nothing is stored.
- **CSV import** (v0.13.0, approved 2026-12-31; no format change): still-core `import.rs` tells the exporter by its header row (Apple Passwords, Chrome, Firefox, Bitwarden, 1Password, KeePassXC, LastPass, Proton Pass; names in any order and case) and makes each row a password or a note, or a `Skipped` with a reason (no password, empty note, unsupported kind, username or website over the limits); passwords and notes are kept exactly, labels fall back to the website's host, then the username. UTF-8, `FILE_MAX` 10 MB, `ROWS_MAX` 10,000, `csv` crate. `import_choose` reads the file chosen in an `rfd` dialog in Rust, wipes the bytes, and `Backend::import_stage` keeps the `Parsed` rows in the session (dropped at lock, like the deleted secret) and returns a `Preview` without passwords or notes; `import_confirm` (`import_rows`) adds one new Lens, or one per folder in first-appearance order, at the top, each with its own key, in one write (kept staged if it fails). A password's notes become a note labelled `<label> (notes)`. `import_duplicates` marks rows with the same type, label, username and url as a secret in a readable Lens or an earlier row (passwords aren't compared); skipped unless `include_duplicates`. `import_trash_source` moves the imported file to the Trash, only after a successful confirm. Property tests and a `csv_import` fuzz target cover the parser. There is no CSV export (planned as its own release).
- **Undo for a deleted secret lives in memory only:** the session keeps the last deleted item as stored (value still encrypted) with its position for 30 s (`RESTORE_MS`); `restore_item` puts that exact item back as a normal saved change. A later delete replaces it, and lock drops it.

**Key hierarchy** (in Rust in [crates/still-core](crates/still-core); v0.1.x did it in JavaScript, in `crypto.ts`, which is in the git history):
1. Master password → Argon2id (`crypto_pwhash`, SENSITIVE limits, 16-byte salt) → a derived key that wraps a random 32-byte **app master key** (`encryptMasterKey` / `decryptMasterKey`).
2. Each Lens has its own random 32-byte **lens key**, wrapped by the app master key (`encryptLensMasterKey`).
3. Each item value is encrypted with a per-item subkey derived from the lens key: `crypto_kdf_derive_from_key` with context `StillSec` and a random uint32 subkey id (`encrypt` / `decrypt`).

All ciphers are XChaCha20-Poly1305 IETF. Ciphertexts are base64 (ORIGINAL variant) with a leading version byte: `1` for v1 blobs (item ciphertexts also store the subkey id as a 4-byte little-endian value after it), `2` for the two v2 blobs. Changing any of these formats breaks existing vaults, so bump the version and keep the read path for older versions.

**Vault format v2** ([docs/vault-format-v2.md](docs/vault-format-v2.md), approved 2026-10-13; [crates/still-core/src/v2.rs](crates/still-core/src/v2.rs)): the file's header holds only the Argon2id settings (recorded, from SENSITIVE up to 16 passes and 4 GiB), the salt, the app key wrapped under the password key (`masterKey`), the body, a checksum and `migratedFrom`. The body (key: `crypto_kdf` id 1, context `StillVlt`, from the app key) seals both v1 list strings, unchanged, length-prefixed and padded to 4 KiB. Associated data binds the body to the settings and `masterKey`. A file must be byte for byte what v2 writes. Errors: header problems are damaged data before Argon2id; a `masterKey` that doesn't open is a wrong password (it can also be tampering); a body that doesn't open is damaged data. New vaults are v2 (v1 next to existing v1 values, such as set-aside copies). A v1 vault converts on its first unlock: the v2 file is built and checked with an independent second Argon2id run during the password step, then `store.rs` keeps the v1 bytes as `vault-v1.json` (crash-safe; never replaced, and deleted only by the user through Kept copies, which moves a file to the Trash), writes v2 and reads it back. If converting fails, the vault stays v1 and it isn't tried again until Still restarts. `store.rs` records the conversion in `state.json` (versions up to 0.8 had the page keep a `still-converted-v2` marker in localStorage); a v1 file in a converted vault's place asks ("Open anyway") and isn't converted; an unreadable file next to a kept v1 file offers to put it back. Saves seal onto the header the vault was unlocked with and refuse another vault's. **Changing the master password** (`vault_change_password`, v0.7.0) rewrites only `kdf` and `masterKey` (and reseals the body, which is bound to them): the current password is checked with Argon2id, the same app key is wrapped under the new one with a fresh salt and `Strength` Standard (SENSITIVE) or Stronger (8 passes, 1 GiB), and a second independent run must open the result before `Store::write_rekeyed_v2` writes it; the three runs happen outside the mutex like unlock (a Lock or a save meanwhile wins). `.bak` then becomes a copy of the new file; other kept copies are listed to the user, never deleted. v1 vaults get `needs-upgrade`. `fixtures/vault-v2` is the golden v2 vault (vault-v1's contents); never regenerate it.

**Persistence is the vault file** ([store.rs](src-tauri/src/store.rs)): `vault.json` in the app-data folder (`~/Library/Application Support/com.still.app/` on macOS; debug builds use its `dev` subfolder, since they share the identifier). In format v1 it holds the values below as the exact strings older versions kept in localStorage, under a header (`format: "still-vault"`, `formatVersion: 1`, `migratedFrom`); format v2 (above) holds the two lists inside its encrypted body. Writes are atomic (temp file, flush, rename, flush folder), `vault.json.bak` keeps the previous version (refreshed by copying, so `vault.json` never goes missing), a damaged file or a lone `.bak` is never written over, and the folder is 0700 and the files 0600. A `.lock` file held with `File::try_lock` lets one copy of Still at a time use the vault; a second gets `already-open`.

**`state.json`** ([record.rs](src-tauri/src/record.rs), v0.9.0) sits next to the vault file, written the same way: the moved and conversion markers (versions up to 0.8 kept both in the page's localStorage), and the vault file Still saved last (SHA-256 of the file, and of its password header: v2's `kdf` + `masterKey`, v1's salt + wrapped key). Every write of `vault.json` goes through `Store::put_vault`, which records the new file as `pending` first (if that fails, the vault isn't written), then as `saved`, so a crash in between is no false alarm. Only start-up creates the record: the first start without one takes the page's localStorage markers into it and trusts the vault file there (`accept_file`). A file that is neither `saved` nor `pending` is `FileCheck::Replaced` (`same_password` if its header matches): start-up shows the "replaced" screen, unlock refuses with `file-replaced` before Argon2id (the page goes back to start-up), and only the user's **Open it** (`startup_open_replaced`) records it. A missing, damaged or unknown-version `state.json` counts as missing.

The values:
- `still-encrypted-master-key`, `still-salt`, `still-has-pin`: vault setup. When the first two are missing, the app shows `CreatePasswordScreen`, or the recovery screen if any Lens data is left. `still-has-pin` is always written as `"false"`: the PIN never worked and was removed.
- `still-lenses`, `still-recycle-bin`: JSON arrays of lenses. Each lens has its wrapped key in `encryptedMasterKey`, and its items stay encrypted.

**The move from localStorage** (decided in [startup.rs](src-tauri/src/startup.rs); [startup.ts](src/platform/tauri/startup.ts), run by [StillApp.tsx](src/app/StillApp.tsx), sends Rust the old `still-*` values and the two markers, since only the page can read localStorage): with no vault file, every `still-*` localStorage value is copied unchanged into a new file (Rust refuses to overwrite one and checks it back), then the record's moved marker (`still-moved-to-file` in localStorage up to v0.8) holds the time and a SHA-256 fingerprint. Since v0.9.0 the page writes nothing to localStorage: it is never changed or deleted. Later starts use the file; if the old copy changed since (an older version ran), the app says so once. With the marker but no file, it reports the file missing and brings back the old copy only if asked. Downgrades after the move aren't supported: older versions only see the frozen old copy.

Older versions kept the vault in localStorage, which belongs to one origin and one WebKit data folder. On macOS (checked 2026-09-27), that's where the move reads from:
- **Release or bundled build:** origin `tauri://localhost`, data in `~/Library/WebKit/com.still.app/`. Both this folder and the vault file's come from `identifier`, so never change `identifier`.
- **`npm run tauri:dev`:** origin `http://localhost:3000`. The binary isn't bundled, so its data lives in `~/Library/WebKit/still/`, named after the executable. Keep the dev port at 3000; Vite uses `strictPort`, and tests pin both the port and `identifier`.

Recycle-bin entries older than 7 days are purged when the vault is unlocked. One whose `deletedAt` can't be read (missing, null, not a date, or not a string or number) is kept until deleted by hand, since deleting can't be undone; v0.1.0 to v0.6.0 purged those. Entries that aren't objects hold no Lens and are purged. New ids are 128 random bits in hex. v0.1.0's ids were `Date.now().toString(36)`; they're kept as they are.

**Rust core.** [crates/still-core](crates/still-core) implements the v1 format byte for byte like the JavaScript `crypto.ts` that v0.1.x shipped, on libsodium 1.0.22, the same release v0.1.x shipped, and the vault backend (`src/vault/`, described above).
- `sodium.rs` is the crate's only `unsafe` code. Argon2id runs one at a time per process (a 1 GiB lock), so tests need no guard of their own.
- `format.rs` parses and writes blobs and never panics.
- `crypto.rs` holds the operations and the `Key` type, which is zeroed on drop and prints as `Key(redacted)`.
- `error.rs`: `WrongKey`, `Corrupt`, `PasswordHashFailed`, `EmptyPlaintext`, `NotUtf8`.
- `generate.rs` (v0.10.0): random passwords for the Add/Edit secret dialogs. Each character comes from libsodium's `randombytes_uniform` (no modulo bias) over the chosen kinds (lowercase, uppercase, digits, the symbols `!#$%&*+-=?@^_~`, optionally without the look-alikes `0Oo1lI|`), 8 to 64 long; a password missing a chosen kind is drawn again, so all that qualify are equally likely. `strength_bits` is log2 of the count that qualify (inclusion–exclusion), rounded down. Values live in `SecretText`. `generate_passphrase` (v0.12.0) joins 4 to 8 words with hyphens, each drawn the same way from the EFF's long word list (`data/eff_large_wordlist.txt`, exactly as published, SHA-256 pinned by a test; CC BY 3.0 US, credited in the README) less its four hyphenated words: 7,772 words, 12.92 bits each.
- `strength.rs` (v0.12.0): zxcvbn (`zxcvbn` 3.1.1, default features off) rates a typed master password 0–4 with a warning and suggestions, for the page's meter (`features/vault/ui/NewPasswordFields.tsx`, shared by the create and change screens, rated 300 ms after typing pauses). Advice only; zxcvbn's own copies aren't wiped (SECURITY.md).
- `session.rs`: `Unlocked` holds the app key and the Lens keys that opened, built without any lock held (Argon2id takes seconds). `create()` derives the key a second time and refuses unless the new blob opens to the same app key, because a wrong derivation there would lock the vault forever. `SecretText` carries passwords and values, zeroes itself on drop and never prints. `SessionError::code()` gives the same codes as the JS `VaultCrypto`.

**The Tauri side** ([src-tauri/src](src-tauri/src)): `vault.rs` keeps the vault backend over the vault file in a `Mutex`, registered in `setup`; locking drops the keys. `commands.rs` holds the thirty-seven commands: `vault_state`, `vault_create`, `vault_unlock`, `vault_lock`, `vault_touch`, `vault_set_aside`, `vault_change_password`, `lens_create`, `lens_rename`, `lens_forget`, `lens_restore`, `lens_delete`, `item_add`, `item_update`, `item_delete`, `item_restore`, `item_reveal`, `backup_save`, `restore_choose`, `restore_check`, `restore_confirm`, `kept_list`, `kept_trash`, `import_choose`, `import_confirm`, `import_cancel`, `import_trash_source`, `item_copy`, `item_copy_field`, `password_generate` (only while unlocked; one `options` argument, unknown fields refused), `passphrase_generate` and `password_strength` (no vault needed: the create-password screen uses them), and for start-up `startup_open`, `startup_use_old_copy`, `startup_open_old_format`, `startup_restore_v1` and `startup_open_replaced`. Argon2id runs in `spawn_blocking`, outside the mutex. Create, unlock, every change, reveal, copy, `password_generate`, `import_choose`, `import_confirm`, `import_trash_source` and `vault_touch` count as activity; `vault_state`, `vault_lock`, `vault_set_aside` and the start-up commands don't. `build.rs` declares them, so Tauri refuses anything [capabilities/default.json](src-tauri/capabilities/default.json) doesn't allow: exactly these thirty-seven plus `core:event:allow-listen`/`allow-unlisten`, and `core:window:allow-start-dragging`/`allow-internal-toggle-maximize` so the overlay title bar can move and zoom the window (`data-tauri-drag-region`), for the `main` window, with no `core:default`.
- `clipboard.rs`: `item_copy` writes through `arboard` (used directly; the Tauri plugin wraps it), marked for clipboard history to skip. It clears after 30 s, on lock and on quit, only while the clipboard still holds that value, recognised by a keyed BLAKE2b fingerprint. Tests use a fake clipboard.
- `autolock.rs`: locks after 5 minutes idle (on the monotonic clock, so setting the wall clock back can't hold it open) or when the wall clock runs ahead of the monotonic one (the computer slept). On macOS, `macos_lock.rs` also locks as the computer goes to sleep and when the screen locks (reasons `sleep`, `screen`), through `watcher::lock_now`. Debug builds accept `STILL_IDLE_SECONDS` (5 at least) for manual checks; release builds ignore it.
- `store.rs`: the vault file, as described under Persistence. Its tests use temporary folders and import the real exported vault.
- `startup.rs`: the start-up decision (use the file, move the old copy once, notice a changed old copy or a replaced vault file, report a missing file). `gather` collects the inputs and the pure `decide` follows the table in the module doc; a test runs every combination against that table written out as data. The fingerprint is SHA-256 (libsodium's, in `sodium.rs`) of the old values as `JSON.stringify` wrote them, keys sorted by UTF-16 code units, so markers set by earlier versions still match; tests pin it to fingerprints from the TypeScript code.
- `watcher.rs`: one thread, ticking every second: auto-lock (then clears the clipboard and emits `vault-locked` with `idle` or `sleep`) and the clipboard's 30-second clear. Adding a command means updating all three places; a test checks they agree.

Differences from `crypto.ts`, on purpose:
- Every decrypt checks the version byte, including the master key's.
- Damaged master-key data is `Corrupt` before any Argon2id run.
- Blank values are refused using JavaScript's definition of whitespace.

Other notes:
- `tests/golden_v1.rs` and `tests/vectors_v1.rs` must always pass.
- libsodium is always built at `opt-level = 3` (root `Cargo.toml`), or Argon2id tests take minutes.
- Building needs a C compiler (Xcode Command Line Tools on macOS, build-essential on Linux). Run `cargo test -p still-core` for this crate alone.

## Conventions

- **The design system** (approved on a mockup, 2026-10-05) lives in [globals.css](src/app/globals.css) and [src/shared/ui](src/shared/ui). Style components with Tailwind classes on its tokens only, never hard-coded colours:
  - colours: surfaces `bg`, `sidebar`, `raised`, `field`, `hover`, `selected`, `hairline`; greys `g1` (primary text) to `g7`, which alone carry the hierarchy; `danger`, `warning`, `success`; the accent, Ink (`accent-fill` for buttons with `on-accent` text, `accent` for rings, selected icons and the glow, `accent-text`, `accent-soft`); `wash` for hover backgrounds. Each has light and dark values, and the app follows the system. Every text and icon pair passes WCAG AA; check new pairs.
  - type: Geist and Geist Mono (Fontsource, bundled), sizes `text-12/13/14/16` only, weights 400/500/600.
  - radii `rounded-4/6/8/12`; spacing on a 4px grid.
  - icons: only `Icon` (Still's own set, 16px, 1.5px stroke); no icon library.
  - motion: none on frequent actions; colour changes over 150ms; name the transitioned properties (never `transition: all`); Tailwind 4's `scale-*` sets the `scale` property, so transition `scale`, not `transform`. Respect reduced motion (keep fades, drop movement).
  - controls: use the shared pieces (Button, IconButton, TextField, SegmentedControl, Menu, Dialog, Toaster, Kbd). Focus shows through the `focus-ring` utility, a box-shadow, because Safari before 16.4 draws outlines with square corners. `hover:` applies only on a real pointer.
- **Styles: Tailwind 4 must work on macOS 12's Safari 15.4.** `@tailwindcss/vite` builds the CSS, and Vite runs Lightning CSS with a Safari 15.4 target, in dev and release, which adds fallbacks for newer CSS. Avoid what it can't fix: `color-mix()` (opacity modifiers like `bg-black/50` on token colours; use a token or an rgb() value), Tailwind's gradient utilities (they interpolate `in oklab`; write the gradient in an arbitrary property), `@starting-style` (use a `data-mounted` attribute set a frame after mounting) and CSS nesting. In `globals.css`, our own element rules live in `@layer base`, so utility classes beat them (unlayered rules would beat every utility). Only `src/` and `index.html` are scanned for classes. Fonts must never be inlined as `data:` URLs (`font-src 'self'` blocks them); `vite.config.ts` and `check-dist` make sure.
- UI tests replace the vault commands with [src/test/fakeVaultApi.ts](src/test/fakeVaultApi.ts), which follows their contract (states, error codes, nothing while locked). In happy-dom, spy on `localStorage` itself, not `Storage.prototype` (that spy sees nothing), and restore it with `mockRestore()`, because `vi.restoreAllMocks()` doesn't.
- The `@/*` path alias maps to `src/`. Use it for imports across folders; keep imports within a folder relative.
- Domain terms: a **Lens** is an encrypted collection. An **Item** is a `password`, `key`, or `note` stored in a Lens. The UI calls the recycle bin "Archive", and deleting a Lens is called "forget".

## Owner's goals

### Direction
Restructure Still into a polished, professional Tauri desktop app. Still
stays a local-first secret manager.
- Replace Next.js static export with Vite + React + TypeScript. Next.js adds
  nothing for a desktop app that must stay fully static.
- Move encryption, key handling and storage into Rust, exposed to the UI
  through Tauri commands. TypeScript and React handle the UI only. Secrets
  should never live in the webview longer than needed.
- Store the vault in an app data file via Rust instead of localStorage.
- Add tests: Rust unit tests for crypto and storage, Vitest for the UI.
- Professional repo hygiene: SECURITY.md (important for a vault),
  CHANGELOG.md, CONTRIBUTING.md, and GitHub Actions that build releases.
- Keep the webview UI; a native Rust GUI is low priority and not needed.

### Priorities, in order
1. Security and correctness. This is a vault; a bug can lose or leak secrets.
2. Architecture: the moves above.
3. Design and UX polish.

### Hard rules
- Existing vaults must keep working. Any change to storage or the encrypted
  format needs a migration path and a test using a real old vault. Never
  change the format without my explicit approval. The version byte and the
  old decrypt path must stay.
- Use well-known, audited crates for cryptography. Never write custom crypto.
- No network calls, analytics or remote dependencies at runtime.
- Secrets must never be logged, printed or kept in memory longer than needed.
- Plan before any multi-file change, and wait for approval.
- Add tests before refactoring the code they cover. Commit in small steps.

### Decisions

**Rust crypto uses `libsodium-sys-stable`** (decided 2026-09-27). Being byte-for-byte compatible with existing vaults matters more than being pure Rust. Linking the same audited libsodium that the JS app uses today reproduces `crypto_pwhash`, XChaCha20-Poly1305 IETF and `crypto_kdf_derive_from_key` exactly. We rejected the RustCrypto `argon2` and `blake2` crates, because they are partly unaudited and would need to be proven equivalent. Requirements:
- **Reproducible, offline builds (done in stage 3a).** The crate is pinned to `=1.24.6` (since v0.12.1; it still builds the archives below, the libsodium source shipped since v0.2.0), with no `fetch-latest` or pkg-config. It can't build from source on Windows MSVC and would download a prebuilt zip that changes in place upstream. So both signed archives live in [vendor/libsodium](vendor/libsodium/README.md), and `.cargo/config.toml` sets `SODIUM_DIST_DIR` to that folder. The build script still checks each archive against libsodium's pinned minisign key. CI rebuilds libsodium with `cargo build --offline --locked` on every OS. To update libsodium, follow vendor/libsodium/README.md.
- **No network at runtime.** Link libsodium statically into the app binary. The app must not download or load anything at runtime.
- **Only two modules use `unsafe`:** `crates/still-core/src/sodium.rs`, and (approved 2026-10-20) `src-tauri/src/macos_lock.rs`, which registers for macOS's sleep and screen-lock notifications and never touches keys or vault data. Both crates are `#![deny(unsafe_code)]`, and each `unsafe` block says why it's sound. Keys are wiped with `sodium_memzero`; no zeroize or secrecy crates.
- **Tests gate the port.** The golden v1 vault fixture and the JS-generated test vectors must pass before any UI calls into the Rust crypto. They pass in `crates/still-core/tests/` on all three OSes.