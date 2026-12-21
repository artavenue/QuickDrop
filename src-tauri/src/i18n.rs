//! Minimal runtime language switch for backend strings (toasts, errors, tray menu).
//! English is the default; German is selected via `settings.language = "de"`.

use std::sync::atomic::{AtomicBool, Ordering};

static GERMAN: AtomicBool = AtomicBool::new(false);

pub fn set_language(code: &str) {
    GERMAN.store(code.eq_ignore_ascii_case("de"), Ordering::Relaxed);
}

pub fn is_german() -> bool {
    GERMAN.load(Ordering::Relaxed)
}

/// `tr!(english, german)` – picks the expression for the active language.
/// Works with `&str` literals and with `format!(…)` pairs alike.
#[macro_export]
macro_rules! tr {
    ($en:expr, $de:expr $(,)?) => {
        if $crate::i18n::is_german() {
            $de
        } else {
            $en
        }
    };
}
