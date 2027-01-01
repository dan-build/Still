//! CSV import: one export per password manager, as each writes it (made-up
//! entries), and the edge cases every export can hit.

use proptest::prelude::*;
use still_core::crypto::is_js_whitespace;
use still_core::import::{
    host, parse, ImportError, Kind, Parsed, SkipReason, Source, FILE_MAX, ROWS_MAX,
};

fn ok(text: &str) -> Parsed {
    parse(text.as_bytes()).expect("reads")
}

/// (label, kind, value, username, url, notes, folder) of a row.
type Fields<'a> = (
    &'a str,
    Kind,
    &'a str,
    &'a str,
    &'a str,
    Option<&'a str>,
    &'a str,
);

fn rows(parsed: &Parsed) -> Vec<Fields<'_>> {
    parsed
        .rows
        .iter()
        .map(|r| {
            (
                r.label.as_str(),
                r.kind,
                r.value.expose(),
                r.username.as_str(),
                r.url.as_str(),
                r.notes.as_ref().map(|n| n.expose()),
                r.folder.as_str(),
            )
        })
        .collect()
}

fn skipped(parsed: &Parsed) -> Vec<(u64, &str, SkipReason)> {
    parsed
        .skipped
        .iter()
        .map(|s| (s.line, s.label.as_str(), s.reason))
        .collect()
}

use Kind::{Note, Password};

#[test]
fn apple_passwords() {
    let p = ok("Title,URL,Username,Password,Notes,OTPAuth\r\n\
        example.com (ana@example.com),https://example.com/,ana@example.com,hunter2 ,\"Recovery codes:\r\n1111 2222\",otpauth://totp/x?secret=ABC\r\n\
        bank.example,https://bank.example/login,ana,,,\r\n");
    assert_eq!(p.source, Source::ApplePasswords);
    assert_eq!(
        rows(&p),
        [(
            "example.com (ana@example.com)",
            Password,
            "hunter2 ",
            "ana@example.com",
            "https://example.com/",
            Some("Recovery codes:\r\n1111 2222"),
            ""
        )]
    );
    assert_eq!(skipped(&p), [(3, "bank.example", SkipReason::NoPassword)]);
    assert_eq!(p.one_time_codes, 1);
}

#[test]
fn chrome_with_and_without_notes() {
    let p = ok("name,url,username,password,note\n\
        example.com,https://example.com/,ana,pw1,\n\
        ,https://www.Shop.example:8443/cart,bo,pw2,gift card inside\n");
    assert_eq!(p.source, Source::Chrome);
    assert_eq!(
        rows(&p),
        [
            (
                "example.com",
                Password,
                "pw1",
                "ana",
                "https://example.com/",
                None,
                ""
            ),
            (
                "shop.example",
                Password,
                "pw2",
                "bo",
                "https://www.Shop.example:8443/cart",
                Some("gift card inside"),
                ""
            ),
        ]
    );
    // Older Chrome exports have no note column.
    let p = ok("name,url,username,password\nexample.com,https://example.com/,ana,pw1\n");
    assert_eq!(p.source, Source::Chrome);
    assert_eq!(p.rows.len(), 1);
}

#[test]
fn firefox_labels_by_host() {
    let p = ok("\"url\",\"username\",\"password\",\"httpRealm\",\"formActionOrigin\",\"guid\",\"timeCreated\",\"timeLastUsed\",\"timePasswordChanged\"\n\
        \"https://accounts.example.org\",\"ana\",\"pw\",,\"https://accounts.example.org\",\"{0a1b}\",\"1700000000000\",\"1700000000000\",\"1700000000000\"\n\
        \"https://nouser.example\",\"\",\"pw\",,\"\",\"{0a1c}\",\"1\",\"1\",\"1\"\n");
    assert_eq!(p.source, Source::Firefox);
    assert_eq!(
        rows(&p).iter().map(|r| (r.0, r.3)).collect::<Vec<_>>(),
        [("accounts.example.org", "ana"), ("nouser.example", "")]
    );
}

#[test]
fn bitwarden_logins_notes_and_folders() {
    let p = ok("folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n\
        Work,1,login,Mail,,,0,https://mail.example,ana,pw,JBSWY3DP\n\
        ,,note,Wi-Fi,\"SSID home\npass abc\",,0,,,,\n\
        Work,,note,Empty,,,0,,,,\n\
        ,,card,Visa,,,0,,,,\n");
    assert_eq!(p.source, Source::Bitwarden);
    assert_eq!(
        rows(&p),
        [
            (
                "Mail",
                Password,
                "pw",
                "ana",
                "https://mail.example",
                None,
                "Work"
            ),
            ("Wi-Fi", Note, "SSID home\npass abc", "", "", None, ""),
        ]
    );
    assert_eq!(
        skipped(&p),
        // Lines, not rows: the Wi-Fi note takes two.
        [
            (5, "Empty", SkipReason::EmptyNote),
            (6, "Visa", SkipReason::Unsupported)
        ]
    );
    assert_eq!(p.one_time_codes, 1);
}

#[test]
fn one_password() {
    let p = ok(
        "Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\n\
        GitHub,https://github.com,ana,pw,,false,false,dev,\"two lines\nhere\"\n",
    );
    assert_eq!(p.source, Source::OnePassword);
    assert_eq!(
        rows(&p),
        [(
            "GitHub",
            Password,
            "pw",
            "ana",
            "https://github.com",
            Some("two lines\nhere"),
            ""
        )]
    );
}

#[test]
fn keepassxc_drops_the_root_group() {
    let p = ok("\"Group\",\"Title\",\"Username\",\"Password\",\"URL\",\"Notes\",\"TOTP\",\"Icon\",\"Last Modified\",\"Created\"\n\
        \"Root\",\"Router\",\"admin\",\"pw1\",\"http://192.168.1.1\",\"\",\"\",\"0\",\"2026-01-01T00:00:00Z\",\"2026-01-01T00:00:00Z\"\n\
        \"Root/Work/Servers\",\"db\",\"root\",\"pw2\",\"\",\"\",\"\",\"0\",\"2026-01-01T00:00:00Z\",\"2026-01-01T00:00:00Z\"\n");
    assert_eq!(p.source, Source::KeePassXc);
    assert_eq!(
        rows(&p).iter().map(|r| (r.0, r.6)).collect::<Vec<_>>(),
        [("Router", ""), ("db", "Work/Servers")]
    );
}

#[test]
fn lastpass_secure_notes() {
    let p = ok("url,username,password,totp,extra,name,grouping,fav\n\
        https://example.com,ana,pw,,,Example,Social,0\n\
        http://sn,,,,door code 1234,Home,,0\n\
        http://sn,,,,\"NoteType:Credit Card\nNumber:4111\",Card,,0\n");
    assert_eq!(p.source, Source::LastPass);
    assert_eq!(
        rows(&p),
        [
            (
                "Example",
                Password,
                "pw",
                "ana",
                "https://example.com",
                None,
                "Social"
            ),
            ("Home", Note, "door code 1234", "", "", None, ""),
        ]
    );
    assert_eq!(skipped(&p), [(4, "Card", SkipReason::Unsupported)]);
}

#[test]
fn proton_pass_uses_the_email_when_there_is_no_username() {
    let p = ok(
        "type,name,url,email,username,password,note,totp,createTime,modifyTime,vault\n\
        login,Shop,https://shop.example,ana@example.com,,pw,,,1700000000,1700000000,Personal\n\
        note,Alarm,,,,,1234#,,1700000000,1700000000,Personal\n\
        alias,Alias,,x@alias.example,,,,,1700000000,1700000000,Personal\n",
    );
    assert_eq!(p.source, Source::ProtonPass);
    assert_eq!(
        rows(&p),
        [
            (
                "Shop",
                Password,
                "pw",
                "ana@example.com",
                "https://shop.example",
                None,
                "Personal"
            ),
            ("Alarm", Note, "1234#", "", "", None, "Personal"),
        ]
    );
    assert_eq!(skipped(&p), [(4, "Alias", SkipReason::Unsupported)]);
}

#[test]
fn headers_match_in_any_order_and_case_with_a_bom() {
    let p = ok("\u{feff} Password ,USERNAME,Url,Name\r\npw,ana,https://x.example,X\r\n");
    assert_eq!(p.source, Source::Chrome);
    assert_eq!(rows(&p)[0].0, "X");
    assert_eq!(rows(&p)[0].2, "pw");
}

#[test]
fn labels_fall_back_to_the_host_then_the_username() {
    let p = ok("name,url,username,password\n\
        ,https://user:pass@WWW.Example.com:8443/a?b#c,ana,pw\n\
        ,,bo,pw\n\
        ,,,pw\n\
        ,https://[::1]:8080/x,,pw\n");
    assert_eq!(
        rows(&p).iter().map(|r| r.0).collect::<Vec<_>>(),
        ["example.com", "bo", "Imported password", "[::1]"]
    );
}

#[test]
fn passwords_are_kept_exactly_and_blank_ones_skipped() {
    // U+3000 is JavaScript whitespace: such a password is blank to Still's forms.
    let p = ok("name,url,username,password\nA,,,\"  a b  \"\nB,,,\"\u{3000}\t\"\n");
    assert_eq!(rows(&p)[0].2, "  a b  ");
    assert_eq!(skipped(&p), [(3, "B", SkipReason::NoPassword)]);
}

#[test]
fn fields_over_the_limits_skip_the_row() {
    let long_user = "u".repeat(257);
    let long_url = format!("https://{}", "a".repeat(2041));
    let fits_user = "é".repeat(256);
    let text = format!(
        "name,url,username,password\nA,,{long_user},pw\nB,{long_url},,pw\nC,,{fits_user},pw\n"
    );
    let p = ok(&text);
    assert_eq!(
        skipped(&p),
        [
            (2, "A", SkipReason::UsernameTooLong),
            (3, "B", SkipReason::UrlTooLong)
        ]
    );
    assert_eq!(rows(&p)[0].0, "C");
}

#[test]
fn files_that_cant_be_imported() {
    assert_eq!(
        parse(b"name,url,username,password\n").unwrap_err(),
        ImportError::Empty
    );
    assert_eq!(parse(b"").unwrap_err(), ImportError::UnknownFormat);
    assert_eq!(
        parse(b"a,b,c\n1,2,3\n").unwrap_err(),
        ImportError::UnknownFormat
    );
    assert_eq!(
        parse(b"title,password\nx,y\n").unwrap_err(),
        ImportError::UnknownFormat
    );
    assert_eq!(
        parse(b"name,url,username,password\n\xff,,,pw\n").unwrap_err(),
        ImportError::NotUtf8
    );
    assert_eq!(
        parse(b"name,url,username,password\nA,,,pw\nB,,pw\n").unwrap_err(),
        ImportError::Malformed { line: 3 }
    );
    assert_eq!(
        parse(&vec![b' '; FILE_MAX + 1]).unwrap_err(),
        ImportError::TooLarge
    );
    let many = format!(
        "name,url,username,password\n{}",
        "A,,,pw\n".repeat(ROWS_MAX + 1)
    );
    assert_eq!(
        parse(many.as_bytes()).unwrap_err(),
        ImportError::TooManyRows
    );
    let most = format!(
        "name,url,username,password\n{}",
        "A,,,pw\n".repeat(ROWS_MAX)
    );
    assert_eq!(ok(&most).rows.len(), ROWS_MAX);
}

#[test]
fn hosts() {
    assert_eq!(host("example.com"), "example.com");
    assert_eq!(host("https://www.example.com"), "example.com");
    assert_eq!(host("android://hash@com.example.app/"), "com.example.app");
    assert_eq!(host(""), "");
    assert_eq!(host("https://"), "");
}

#[test]
fn secrets_never_print() {
    let p = ok("name,url,username,password,note\nA,,,hunter2,my notes\n");
    let printed = format!("{p:?}");
    assert!(
        !printed.contains("hunter2") && !printed.contains("my notes"),
        "{printed}"
    );
}

// Property tests: random input never panics, every row that reads is one
// the backend accepts, and rows written as a Chrome export read back exactly.

fn blank(text: &str) -> bool {
    text.chars().all(is_js_whitespace)
}

fn check(parsed: &Parsed) {
    use still_core::vault::backend::{URL_MAX, USERNAME_MAX};
    assert!(parsed.rows.len() + parsed.skipped.len() <= ROWS_MAX);
    for row in &parsed.rows {
        assert!(!blank(&row.label));
        assert!(!blank(row.value.expose()));
        assert!(row.username.encode_utf16().count() <= USERNAME_MAX);
        assert!(row.url.encode_utf16().count() <= URL_MAX);
        assert!(row.notes.as_ref().is_none_or(|n| !blank(n.expose())));
    }
}

const HEADERS: &[&str] = &[
    "Title,URL,Username,Password,Notes,OTPAuth\n",
    "name,url,username,password,note\n",
    "url,username,password,httpRealm,formActionOrigin\n",
    "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n",
    "Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\n",
    "Group,Title,Username,Password,URL,Notes,TOTP\n",
    "url,username,password,totp,extra,name,grouping,fav\n",
    "type,name,url,email,username,password,note,totp,createTime,modifyTime,vault\n",
];

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    #[test]
    fn any_bytes_read_or_are_refused(bytes in proptest::collection::vec(any::<u8>(), 0..2048)) {
        if let Ok(parsed) = parse(&bytes) {
            check(&parsed);
        }
    }

    #[test]
    fn any_rows_under_a_known_header_read_or_are_refused(
        header in 0..HEADERS.len(),
        body in "([a-z\" ,\r\n\u{3000}\u{85}é]|login|note|http://sn|NoteType:){0,200}",
    ) {
        if let Ok(parsed) = parse(format!("{}{body}", HEADERS[header]).as_bytes()) {
            check(&parsed);
        }
    }

    #[test]
    fn a_chrome_export_reads_back_exactly(
        entries in proptest::collection::vec(
            ("\\PC{0,20}", "\\PC{0,30}", "\\PC{0,20}", "\\PC{0,20}", "\\PC{0,40}"),
            1..20,
        ),
    ) {
        let mut writer = csv::Writer::from_writer(Vec::new());
        writer.write_record(["name", "url", "username", "password", "note"]).unwrap();
        for (name, url, username, password, note) in &entries {
            writer.write_record([name, url, username, password, note]).unwrap();
        }
        let bytes = writer.into_inner().unwrap();
        let parsed = parse(&bytes).expect("reads");
        check(&parsed);
        let mut rows = parsed.rows.iter();
        for (name, url, username, password, note) in &entries {
            if blank(password) {
                continue;
            }
            let row = rows.next().expect("one row per entry with a password");
            prop_assert_eq!(row.value.expose(), password.as_str());
            prop_assert_eq!(&row.url, still_core::vault::model::js_trim(url));
            prop_assert_eq!(&row.username, still_core::vault::model::js_trim(username));
            if !blank(name) {
                prop_assert_eq!(&row.label, still_core::vault::model::js_trim(name));
            }
            prop_assert_eq!(row.notes.as_ref().map(|n| n.expose()), (!blank(note)).then_some(note.as_str()));
        }
        prop_assert!(rows.next().is_none());
        prop_assert_eq!(
            parsed.skipped.len(),
            entries.iter().filter(|e| blank(&e.3)).count()
        );
    }
}
