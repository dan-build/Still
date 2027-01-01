//! Still's vault cryptography: the v1 encrypted format, byte for byte the
//! same as the original crypto.ts (the JavaScript code v0.1.x shipped; removed, in the git history),
//! built on libsodium.
//!
//! Only the `sodium` module may use `unsafe` (it wraps libsodium's C API);
//! everything else is safe Rust.

#![deny(unsafe_code)]

pub mod crypto;
pub mod error;
pub mod format;
pub mod generate;
pub mod import;
pub mod session;
pub mod sodium;
pub mod strength;
pub mod v2;
pub mod vault;

pub use crypto::Key;
pub use error::Error;
