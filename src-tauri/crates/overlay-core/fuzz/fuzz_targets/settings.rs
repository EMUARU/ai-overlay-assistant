#![no_main]
//! A settings file is written by hand, by older versions, or cut off half way.
//! Reading it must not panic. When it is accepted, writing it out and reading
//! it back must give the same settings, with nothing left to migrate.

use libfuzzer_sys::fuzz_target;
use overlay_core::settings::parse;

fuzz_target!(|text: &str| {
    let Some(first) = parse(text) else { return };
    first.settings.validate().expect("accepted settings are valid");
    let written = serde_json::to_string(&first.settings).unwrap();
    let again = parse(&written).expect("what we write, we can read");
    assert_eq!(again.settings, first.settings);
    assert!(!again.hotkeys_migrated);
    assert!(again.proxy_password.is_none());
});
