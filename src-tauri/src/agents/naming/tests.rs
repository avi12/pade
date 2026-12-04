use crate::agents::naming::sanitize;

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
