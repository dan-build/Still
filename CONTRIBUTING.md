# Contributing

Thanks for helping. Still is a vault: a bug can lose or leak someone's secrets. That is why the rules below are strict.

## Get it running

You need:

- **Node.js 24**, the version in `.nvmrc`.
- **Rust.** `rust-toolchain.toml` pins the version, and rustup installs it for you.
- **A C compiler,** to build libsodium: Xcode Command Line Tools on macOS, `build-essential` on Linux. On Windows, a prebuilt, signed libsodium is used from `vendor/libsodium`. Builds never download libsodium; see [vendor/libsodium/README.md](vendor/libsodium/README.md).
- **On Linux,** the [Tauri system dependencies](https://tauri.app/start/prerequisites/).

```bash
npm ci
npm run tauri:dev
```

Development builds keep their own vault, separate from any installed release build (see [SECURITY.md](SECURITY.md)).

## Where things live

- `src/app/`: the app shell and the lock screens.
- `src/features/<feature>/{model,ui}`: pure logic in `model`, React views in `ui`. Tests sit next to the code.
- `src/platform/tauri/`: the only code that calls Rust: the vault commands, start-up (which reads an older version's localStorage for Rust) and auto-lock.
- `src/test/`: test helpers (`fakeVaultApi.ts` stands in for the vault commands).
- `src-tauri/`: the desktop shell, the vault file and the commands. `crates/still-core/`: the Rust core: the v1 and v2 vault formats and their crypto, and the vault backend (`src/vault/`), which holds every rule about stored vault data.

## Before you push

```bash
npm run check
```

This runs exactly what CI runs:

- Vitest
- ESLint (no warnings allowed)
- `tsc -b`
- `vite build`, then `scripts/check-dist.mjs` on the build
- `cargo fmt --check`
- `cargo clippy` (with `-D warnings`)
- `cargo test`

## Rules

- **Existing vaults must keep opening.** Never change these without the maintainer's explicit approval:
  - the bundle `identifier` (`com.still.app`). It names the folder every vault lives in.
  - the dev URL `http://localhost:3000`.
  - the encrypted formats: v1 (the version byte, the byte layout, and the Argon2id and KDF parameters) and v2 ([docs/vault-format-v2.md](docs/vault-format-v2.md)), including the read paths for older versions.

  Tests enforce all of these.
- **Keep the content security policy strict.** Never add a remote origin or inline code to the release `csp` in `src-tauri/tauri.conf.json`. Tests check every source.
- **Never regenerate or edit the fixtures** (`fixtures/vault-v1*`, `fixtures/vault-v2*`, `fixtures/vault-behaviour-v1`) to make a test pass. A failing golden test means existing vaults would break. Every fixture is pinned in `fixtures/SHA256SUMS` (checked by `crates/still-core/tests/fixtures_pinned.rs`); a new fixture adds its line there in the same commit.
- **Write the tests first, then refactor** the code they cover.
- **Tests marked `it.fails` (in Rust, `#[should_panic]` on a test of the right behaviour) are known bugs.** When you fix one, flip it in the same commit.
- **Anything that reads bytes from outside gets property tests** (proptest, as in `crates/still-core/tests/parsers.rs`): random input and changed copies of the fixtures must never panic, and a changed vault must never read or open. Before a release that touches a parser, run the fuzz targets in [`fuzz/`](fuzz/README.md) for a while (Rust nightly).
- **Dependency advisories block CI.** `npm audit` and `cargo audit` fail on any high or critical advisory, dev tools included. To accept one that can't be fixed yet, add an entry with a reason and a review date to `scripts/npm-audit-allowlist.json` (or `.cargo/audit.toml`); an npm entry stops counting after its review date.
- **No custom cryptography.** Use libsodium.
- **`unsafe` Rust lives in two files only:** `crates/still-core/src/sodium.rs` (libsodium) and `src-tauri/src/macos_lock.rs` (macOS sleep and screen-lock notifications). Both crates deny it everywhere else, and each `unsafe` block explains why it's sound.
- **No network calls, analytics or remote code at runtime.**
- **Never log secrets.** That includes passwords, keys and decrypted values.
- **Keep commits and pull requests small.** Each should do one thing, and explain what changed and why.

## Releasing

Releases are built by GitHub Actions ([release.yml](.github/workflows/release.yml)), never on a laptop.

1. **Open a release PR** that:
   - runs `npm run set-version -- X.Y.Z`;
   - renames `## [Unreleased]` in `CHANGELOG.md` to `## [X.Y.Z] - YYYY-MM-DD`, starts a new empty `[Unreleased]`, and updates the compare links;
   - updates the README's download and known-issues sections.
2. **Check before merging:** `npm run check-version -- vX.Y.Z` must pass. Then merge.
3. **Tag `main`:** `git tag vX.Y.Z && git push origin vX.Y.Z`.
4. **The workflow does the rest.** It builds the universal macOS app, checks it (both architectures, ad-hoc signature, bundle id `com.still.app`, version), and creates a **draft** release with the disk image, `SHA256SUMS.txt`, and notes from the CHANGELOG.
5. **Test the draft** on an Intel Mac and an Apple Silicon Mac: an existing vault must still open. Then edit the notes and publish.

Never change the bundle id or the dev port in a release: both decide where existing vaults are found.
