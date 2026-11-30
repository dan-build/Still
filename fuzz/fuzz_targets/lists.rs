//! The stored Lens lists: any text is read or refused without panicking, and
//! a list that reads writes back to text that reads to the same list.
#![no_main]

use libfuzzer_sys::fuzz_target;
use still_core::vault::json::{parse_list, write_list};

fuzz_target!(|data: &[u8]| {
    let Ok(text) = std::str::from_utf8(data) else {
        return;
    };
    if let Ok(list) = parse_list(Some(text)) {
        let written = write_list(&list);
        assert_eq!(parse_list(Some(&written)), Ok(list));
        assert_eq!(write_list(&parse_list(Some(&written)).unwrap()), written);
    }
});
