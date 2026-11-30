//! Ciphertext blobs: any text parses or is refused without panicking, a
//! parsed blob re-encodes to one that parses the same, and decrypting with a
//! fixed key never panics.
#![no_main]

use libfuzzer_sys::fuzz_target;
use still_core::crypto::{decrypt_item, decrypt_lens_key, Key};
use still_core::format::{
    encode_item_blob, encode_key_blob, parse_item_blob, parse_key_blob, parse_salt,
};

fuzz_target!(|data: &[u8]| {
    let Ok(text) = std::str::from_utf8(data) else {
        return;
    };
    if let Ok(blob) = parse_key_blob(text) {
        assert_eq!(parse_key_blob(&encode_key_blob(&blob)), Ok(blob));
    }
    if let Ok(blob) = parse_item_blob(text) {
        assert_eq!(parse_item_blob(&encode_item_blob(&blob)), Ok(blob));
    }
    let _ = parse_salt(text);
    let key = Key::from_bytes([7; 32]);
    let _ = decrypt_lens_key(text, &key);
    let _ = decrypt_item(text, &key);
});
