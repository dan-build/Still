//! Property tests for everything still-core reads from outside: ciphertext
//! blobs, v2 vault and backup files, the stored Lens lists and Archive dates.
//! Random inputs and mutations of the committed fixtures must never panic,
//! and no damaged or tampered file may read as a valid vault. A failure here
//! is a bug in the code, never a reason to change a fixture.
//!
//! Longer, coverage-guided runs of the same parsers live in fuzz/.

mod common;

use std::sync::OnceLock;

use proptest::prelude::*;
use serde_json::Value;
use still_core::crypto::{decrypt_item, decrypt_lens_key, Key};
use still_core::format::{
    encode_item_blob, encode_key_blob, parse_item_blob, parse_key_blob, parse_salt, ItemBlob,
    KeyBlob,
};
use still_core::sodium::{from_base64, to_base64};
use still_core::v2::File;
use still_core::vault::{backup, json, time};

fn config(cases: u32) -> ProptestConfig {
    ProptestConfig {
        cases,
        ..ProptestConfig::default()
    }
}

fn read(path: &str) -> String {
    std::fs::read_to_string(format!(
        "{}/../../fixtures/{path}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .expect("fixture exists")
}

/// The golden v2 vault's text.
fn golden_v2() -> &'static str {
    static TEXT: OnceLock<String> = OnceLock::new();
    TEXT.get_or_init(|| read("vault-v2/vault.json"))
}

/// The golden v2 vault, opened once (one Argon2id run for the whole file):
/// the parsed file, its app key, and every Lens key blob and item blob in it
/// with the key that opens it.
struct Opened {
    file: File,
    password_key: Key,
    app_key: Key,
    lens_blobs: Vec<String>,
    lens_keys: Vec<Key>,
    /// Each item blob, with the index of its Lens key.
    items: Vec<(String, usize)>,
}

fn opened() -> &'static Opened {
    static OPENED: OnceLock<Opened> = OnceLock::new();
    OPENED.get_or_init(|| {
        let file = File::parse(golden_v2()).unwrap();
        let expected = common::fixture("vault-v2/expected.json");
        let password_key = file
            .kdf
            .password_key(expected["password"].as_str().unwrap())
            .unwrap();
        let app_key = file.open_master_key(&password_key).unwrap();
        let body = file.open_body(&app_key).unwrap();
        let (mut lens_blobs, mut lens_keys, mut items) = (Vec::new(), Vec::new(), Vec::new());
        for list in [&body.lenses, &body.bin] {
            let lenses: Value = serde_json::from_str(list).unwrap();
            for lens in lenses.as_array().unwrap() {
                let blob = lens["encryptedMasterKey"].as_str().unwrap().to_owned();
                let lens_key = decrypt_lens_key(&blob, &app_key).unwrap();
                for item in lens["items"].as_array().unwrap() {
                    let value = item["encryptedValue"].as_str().unwrap().to_owned();
                    items.push((value, lens_keys.len()));
                }
                lens_blobs.push(blob);
                lens_keys.push(lens_key);
            }
        }
        assert!(!items.is_empty(), "the golden vault has secrets");
        Opened {
            file,
            password_key,
            app_key,
            lens_blobs,
            lens_keys,
            items,
        }
    })
}

/// One change to a byte string: flip a byte, insert one, delete one, or cut
/// the rest off. `at` is reduced to the string's length.
#[derive(Debug, Clone)]
enum Mutation {
    Flip { at: usize, xor: u8 },
    Insert { at: usize, byte: u8 },
    Delete { at: usize },
    Truncate { at: usize },
}

fn mutation() -> impl Strategy<Value = Mutation> {
    prop_oneof![
        (any::<usize>(), 1..=255u8).prop_map(|(at, xor)| Mutation::Flip { at, xor }),
        (any::<usize>(), any::<u8>()).prop_map(|(at, byte)| Mutation::Insert { at, byte }),
        any::<usize>().prop_map(|at| Mutation::Delete { at }),
        any::<usize>().prop_map(|at| Mutation::Truncate { at }),
    ]
}

fn mutate(bytes: &[u8], mutations: &[Mutation]) -> Vec<u8> {
    let mut out = bytes.to_vec();
    for m in mutations {
        let len = out.len();
        match *m {
            Mutation::Flip { at, xor } if len > 0 => out[at % len] ^= xor,
            Mutation::Insert { at, byte } => out.insert(at % (len + 1), byte),
            Mutation::Delete { at } if len > 0 => {
                out.remove(at % len);
            }
            Mutation::Truncate { at } => out.truncate(at % (len + 1)),
            _ => {}
        }
    }
    out
}

/// Base64-looking text: the alphabet, padding and a few strays.
fn base64ish() -> impl Strategy<Value = String> {
    "[A-Za-z0-9+/=_\\- \n]{0,200}"
}

/// Any JSON value, with the numbers, keys and strings the list reader must
/// either keep exactly or refuse.
fn json_value() -> impl Strategy<Value = Value> {
    let leaf = prop_oneof![
        Just(Value::Null),
        any::<bool>().prop_map(Value::Bool),
        any::<i64>().prop_map(Value::from),
        any::<u64>().prop_map(Value::from),
        any::<f64>().prop_map(Value::from),
        (-1e7..1e7f64).prop_map(Value::from),
        any::<String>().prop_map(Value::String),
        "[0-9]{1,3}|[a-z]{1,4}".prop_map(Value::String),
    ];
    leaf.prop_recursive(4, 48, 6, |inner| {
        prop_oneof![
            prop::collection::vec(inner.clone(), 0..6).prop_map(Value::Array),
            prop::collection::vec(("[0-9]{1,2}|[a-zA-Z]{1,6}|.{0,4}", inner), 0..6)
                .prop_map(|pairs| Value::Object(pairs.into_iter().collect())),
        ]
    })
}

/// `toISOString()` of a time value (ms since 1970, within JavaScript's range).
fn to_iso_string(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let in_day = ms.rem_euclid(86_400_000);
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    let year = if (0..=9999).contains(&year) {
        format!("{year:04}")
    } else {
        format!("{}{:06}", if year < 0 { '-' } else { '+' }, year.abs())
    };
    format!(
        "{year}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        in_day / 3_600_000,
        in_day / 60_000 % 60,
        in_day / 1000 % 60,
        in_day % 1000
    )
}

proptest! {
    #![proptest_config(config(1024))]

    #[test]
    fn blob_parsers_never_panic(text in prop_oneof![base64ish(), any::<String>()]) {
        let _ = parse_key_blob(&text);
        let _ = parse_item_blob(&text);
        let _ = parse_salt(&text);
    }

    #[test]
    fn blobs_round_trip(
        nonce in any::<[u8; 24]>(),
        sealed_key in prop::collection::vec(any::<u8>(), 48),
        subkey_id in any::<u32>(),
        sealed in prop::collection::vec(any::<u8>(), 16..200),
    ) {
        let key = KeyBlob { nonce, sealed: sealed_key.try_into().unwrap() };
        prop_assert_eq!(parse_key_blob(&encode_key_blob(&key)), Ok(key));
        let item = ItemBlob { subkey_id, nonce, sealed };
        prop_assert_eq!(parse_item_blob(&encode_item_blob(&item)), Ok(item));
    }

    /// A blob that parses is one `encode` gives back unchanged, apart from
    /// base64 forms libsodium also accepts; either way it reads the same.
    #[test]
    fn parsed_blobs_reencode_to_the_same_blob(text in base64ish()) {
        if let Ok(blob) = parse_item_blob(&text) {
            prop_assert_eq!(parse_item_blob(&encode_item_blob(&blob)), Ok(blob));
        }
        if let Ok(blob) = parse_key_blob(&text) {
            prop_assert_eq!(parse_key_blob(&encode_key_blob(&blob)), Ok(blob));
        }
    }

    #[test]
    fn v2_parser_never_panics_on_any_text(text in any::<String>()) {
        let _ = File::parse(&text);
        let _ = backup::parse(&text);
    }

    #[test]
    fn list_and_date_parsers_never_panic(text in any::<String>()) {
        let _ = json::parse_list(Some(&text));
        let _ = time::parse_iso(&text);
    }

    /// The list reader keeps a list only if writing it back is exact: what it
    /// accepts reads back to the same list and writes the same text again.
    #[test]
    fn accepted_lists_write_back_exactly(list in prop::collection::vec(json_value(), 0..5)) {
        let text = serde_json::to_string(&list).unwrap();
        if let Ok(read) = json::parse_list(Some(&text)) {
            let written = json::write_list(&read);
            prop_assert_eq!(&written, &text);
            prop_assert_eq!(json::parse_list(Some(&written)), Ok(read));
        }
    }

    /// Every time JavaScript can hold, as `toISOString()` writes it, reads
    /// back to the same time.
    #[test]
    fn iso_dates_read_back(ms in -8_640_000_000_000_000i64..=8_640_000_000_000_000) {
        prop_assert_eq!(time::parse_iso(&to_iso_string(ms)), Some(ms));
    }
}

proptest! {
    #![proptest_config(config(512))]

    /// Any change to the golden v2 file is refused when it's read, before any
    /// password step: its checksum and exact layout leave no room.
    #[test]
    fn a_changed_v2_file_never_reads(mutations in prop::collection::vec(mutation(), 1..4)) {
        let original = golden_v2().as_bytes();
        let changed = mutate(original, &mutations);
        prop_assume!(changed != original);
        let text = String::from_utf8_lossy(&changed);
        prop_assert!(File::parse(&text).is_err());
        prop_assert!(backup::parse(&text).is_err());
    }
}

proptest! {
    #![proptest_config(config(256))]

    /// Even with the checksum recomputed (anyone can), a changed wrapped key
    /// or body never opens: XChaCha20-Poly1305 refuses it.
    #[test]
    fn a_tampered_v2_vault_never_opens(at in any::<usize>(), xor in 1..=255u8) {
        let o = opened();
        let mut master = o.file.clone();
        // Byte 0, the version byte, isn't covered yet: see
        // a_wrapped_key_with_another_version_byte_never_opens.
        let i = 1 + at % (master.master_key.len() - 1);
        master.master_key[i] ^= xor;
        prop_assert!(master.open_master_key(&o.password_key).is_err());

        let mut body = o.file.clone();
        let i = at % body.body.len();
        body.body[i] ^= xor;
        prop_assert!(body.open_body(&o.app_key).is_err());

        // The settings and salt are bound to both.
        let mut kdf = o.file.clone();
        kdf.kdf.salt[at % 16] ^= xor;
        prop_assert!(kdf.open_master_key(&o.password_key).is_err());
        prop_assert!(kdf.open_body(&o.app_key).is_err());
    }

    /// A changed Lens key or secret, still valid base64 and the right shape,
    /// never decrypts, and nothing that isn't one panics.
    #[test]
    fn tampered_blobs_never_decrypt(pick in any::<usize>(), at in any::<usize>(), xor in 1..=255u8, junk in base64ish()) {
        let o = opened();
        let flip = |blob: &str| {
            let mut bytes = from_base64(blob).unwrap();
            // Byte 0 is the version, which has its own refusal.
            let i = 1 + at % (bytes.len() - 1);
            bytes[i] ^= xor;
            to_base64(&bytes)
        };
        let lens = &o.lens_blobs[pick % o.lens_blobs.len()];
        prop_assert!(decrypt_lens_key(&flip(lens), &o.app_key).is_err());
        let (item, k) = &o.items[pick % o.items.len()];
        let key = &o.lens_keys[*k];
        prop_assert!(decrypt_item(&flip(item), key).is_err());
        let _ = decrypt_lens_key(&junk, &o.app_key);
        let _ = decrypt_item(&junk, key);
    }
}

/// Known bug: `open_master_key` doesn't check the wrapped app key's version
/// byte, which XChaCha20-Poly1305 doesn't authenticate, so a key blob marked
/// with another version still opens. Every file goes through `File::parse`,
/// which refuses it first (the sibling below), but a decrypt should check its
/// own version byte, as the v1 ones and `open_body` do.
#[test]
#[should_panic(expected = "opened with another version byte")]
fn a_wrapped_key_with_another_version_byte_never_opens() {
    let o = opened();
    let mut file = o.file.clone();
    file.master_key[0] ^= 1;
    assert!(
        file.open_master_key(&o.password_key).is_err(),
        "opened with another version byte"
    );
}

/// The same change, read as a file (with its checksum recomputed): refused
/// before any password step. The body's version byte too.
#[test]
fn a_file_with_another_version_byte_never_reads() {
    let o = opened();
    let mut file = o.file.clone();
    file.master_key[0] ^= 1;
    assert!(File::parse(&file.to_json()).is_err());
    let mut file = o.file.clone();
    file.body[0] ^= 1;
    assert!(File::parse(&file.to_json()).is_err());
    assert!(file.open_body(&o.app_key).is_err());
}

#[test]
fn the_golden_files_still_read() {
    // The mutation tests mean something only if the originals are accepted.
    assert!(File::parse(golden_v2()).is_ok());
    assert!(File::parse(&read("vault-v2-real/vault.json")).is_ok());
    assert_eq!(to_iso_string(0), "1970-01-01T00:00:00.000Z");
    assert_eq!(
        to_iso_string(8_640_000_000_000_000),
        "+275760-09-13T00:00:00.000Z"
    );
    assert_eq!(
        to_iso_string(-62_198_755_200_000),
        "-000001-01-01T00:00:00.000Z"
    );
}
