#![no_main]
//! Whatever arrives on the Deepgram socket, parsing it must not panic, and
//! the text it gives must already be tidy (a second pass changes nothing).

use libfuzzer_sys::fuzz_target;
use overlay_core::deepgram::{parse_message, tidy_cjk_spacing, ServerMessage};

fuzz_target!(|text: &str| {
    if let Ok(ServerMessage::Results(t)) = parse_message(text) {
        assert_eq!(tidy_cjk_spacing(&t.text), t.text);
    }
});
