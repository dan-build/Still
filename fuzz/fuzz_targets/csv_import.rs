//! CSV import: any bytes are read or refused without panicking, and every
//! row that reads is one the backend will accept.
#![no_main]

use libfuzzer_sys::fuzz_target;
use still_core::crypto::is_js_whitespace;
use still_core::import::{parse, ROWS_MAX};
use still_core::vault::backend::{URL_MAX, USERNAME_MAX};

fn blank(text: &str) -> bool {
    text.chars().all(is_js_whitespace)
}

fuzz_target!(|data: &[u8]| {
    let Ok(parsed) = parse(data) else {
        return;
    };
    assert!(parsed.rows.len() + parsed.skipped.len() <= ROWS_MAX);
    for row in &parsed.rows {
        assert!(!blank(&row.label));
        assert!(!blank(row.value.expose()));
        assert!(row.username.encode_utf16().count() <= USERNAME_MAX);
        assert!(row.url.encode_utf16().count() <= URL_MAX);
        assert!(row.notes.as_ref().is_none_or(|n| !blank(n.expose())));
    }
});
