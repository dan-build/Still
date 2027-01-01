# Fuzzing still-core

Coverage-guided fuzz targets for every still-core parser that reads bytes from outside: ciphertext blobs (`blobs`), v2 vault and backup files (`v2_file`), the stored Lens lists (`lists`), Archive dates (`dates`) and other password managers' CSV exports (`csv_import`). The same parsers, plus the app's vault-file, `state.json` and marker readers, also have property tests that run with every `cargo test` (`crates/still-core/tests/parsers.rs`, `tests/import.rs` and the `*_properties` modules in `src-tauri/src`).

This folder is its own Cargo workspace, so the app's build never includes it.

## Running

Needs Rust nightly and cargo-fuzz:

```bash
rustup toolchain install nightly
cargo install cargo-fuzz --locked
```

From the repository root, seed the corpus with the committed fixtures, then run a target for as long as you like:

```bash
fuzz/seed.sh
cargo +nightly fuzz run v2_file -- -max_total_time=1800
```

A crash is saved under `fuzz/artifacts/<target>/`. Turn it into a failing test in still-core first, then fix the code (see CONTRIBUTING.md). Never change a fixture to make a crash go away. `corpus/` and `artifacts/` stay out of git.
