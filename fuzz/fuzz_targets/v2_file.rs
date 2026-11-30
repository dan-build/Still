//! A v2 vault or backup file: any text is read or refused without panicking,
//! and a file that reads is exactly what v2 writes for it.
#![no_main]

use libfuzzer_sys::fuzz_target;
use still_core::v2::File;
use still_core::vault::backup;

fuzz_target!(|data: &[u8]| {
    let Ok(text) = std::str::from_utf8(data) else {
        return;
    };
    if let Ok(file) = File::parse(text) {
        assert_eq!(file.to_json(), text);
    }
    let _ = backup::parse(text);
});
