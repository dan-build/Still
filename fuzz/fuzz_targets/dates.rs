//! Archive dates: any text is read or refused without panicking, and a date
//! that reads is within JavaScript's range.
#![no_main]

use libfuzzer_sys::fuzz_target;
use still_core::vault::time::parse_iso;

fuzz_target!(|data: &[u8]| {
    let Ok(text) = std::str::from_utf8(data) else {
        return;
    };
    if let Some(ms) = parse_iso(text) {
        assert!(ms.abs() <= 8_640_000_000_000_000);
    }
});
