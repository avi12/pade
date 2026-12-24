use crate::agents::naming::microsoft_copilot::NoReply;
use crate::agents::naming::{named_from, sanitize, SessionName};

#[test]
fn sanitize_kebabs_a_titlecase_phrase() {
    assert_eq!(sanitize("Brave Otter!").as_deref(), Some("brave-otter"));
}

#[test]
fn sanitize_keeps_an_already_kebab_name() {
    assert_eq!(sanitize("brave-otter").as_deref(), Some("brave-otter"));
}

#[test]
fn sanitize_uses_only_the_first_line() {
    assert_eq!(
        sanitize("tidy-name\nwith an explanation").as_deref(),
        Some("tidy-name")
    );
}

#[test]
fn sanitize_caps_at_four_words() {
    assert_eq!(
        sanitize("one two three four five").as_deref(),
        Some("one-two-three-four")
    );
}

#[test]
fn sanitize_collapses_separator_runs() {
    assert_eq!(sanitize("hello___world!!").as_deref(), Some("hello-world"));
}

#[test]
fn sanitize_caps_the_length_at_forty() {
    assert_eq!(sanitize(&"a".repeat(60)), Some("a".repeat(40)));
}

#[test]
fn sanitize_rejects_candidates_too_short_to_mean_anything() {
    assert_eq!(sanitize("x"), None);
    assert_eq!(sanitize("!!!"), None);
    assert_eq!(sanitize(""), None);
}

#[test]
fn readable_transcript_collapses_repeated_repaint_frames() {
    // A fullscreen agent repaints the same frame each spinner tick; only the
    // substantive line should survive once, chrome deduped to a single copy.
    let painted =
        "⠋ Working\nSearch Tel Aviv startups\n⠙ Working\nSearch Tel Aviv startups\n⠹ Working";
    assert_eq!(
        crate::agents::naming::readable_transcript(painted),
        "⠋ Working\nSearch Tel Aviv startups\n⠙ Working\n⠹ Working"
    );
}

#[test]
fn a_hebrew_reply_is_a_name_without_its_direction_controls() {
    assert_eq!(
        named_from(Ok(
            "\u{200f}\u{202b}תיקון התחברות\u{202c}\u{200f}".to_string()
        )),
        Some(SessionName::Named("תיקון-התחברות".to_string()))
    );
    assert_eq!(
        sanitize("\"דוח צה״ל, ג׳ון\"").as_deref(),
        Some("דוח-צה״ל-ג׳ון")
    );
}

#[test]
fn letters_and_marks_of_any_script_survive() {
    for name in [
        "résumé-export",
        "שָׁלוֹם-עולם",
        "हिन्दी-अनुवाद",
        "登录修复",
        "отчёт-2026",
    ] {
        assert_eq!(sanitize(name).as_deref(), Some(name));
    }
    assert_eq!(sanitize(&"א".repeat(60)), Some("א".repeat(40)));
}

#[test]
fn nothing_a_path_could_read_survives() {
    assert_eq!(
        sanitize("..\\תיקייה/..:*?<>|x").as_deref(),
        Some("תיקייה-x")
    );
}

#[test]
fn a_junk_reply_is_unusable_and_an_unasked_one_is_nothing() {
    for junk in ["!!!", "\u{200f}\u{200f}", "🎉", "x"] {
        assert_eq!(
            named_from(Ok(junk.to_string())),
            Some(SessionName::Unusable)
        );
    }
    assert_eq!(
        named_from(Err(NoReply::Unusable)),
        Some(SessionName::Unusable)
    );
    assert_eq!(named_from(Err(NoReply::NotAsked)), None);
}
