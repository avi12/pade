//! What a file or folder name says, word by word.

/// Words by which a picture says it is a logo or an icon.
const CLAIMING_WORDS: &[&str] = &["logo", "logos", "icon", "icons", "favicon", "brand"];
/// Words that only tell variants of one picture apart.
const VARIANT_WORDS: &[&str] = &[
    "dark",
    "light",
    "color",
    "colour",
    "white",
    "black",
    "transparent",
    "square",
    "round",
    "rounded",
    "x",
];
/// Words that name no particular thing, so a logo name may carry them.
const GENERIC_WORDS: &[&str] = &[
    "app", "main", "primary", "mark", "symbol", "the", "plugin", "master", "source", "branding",
    "favicons",
];

/// A name's lowercase words, split at punctuation, digits and `camelCase`.
pub(super) fn words(name: &str) -> Vec<String> {
    let mut words: Vec<String> = Vec::new();
    let mut word = String::new();
    let mut is_after_lowercase = false;
    for character in name.chars() {
        let is_hump = character.is_uppercase() && is_after_lowercase;
        let is_break = !character.is_alphabetic() || is_hump;
        let is_word_finished = is_break && !word.is_empty();
        if is_word_finished {
            words.push(std::mem::take(&mut word));
        }
        if character.is_alphabetic() {
            word.extend(character.to_lowercase());
        }
        is_after_lowercase = character.is_lowercase();
    }
    if !word.is_empty() {
        words.push(word);
    }
    words
}

pub(super) fn is_claim(word: &str) -> bool {
    CLAIMING_WORDS.contains(&word)
}

/// Whether every word is generic or part of the project's own name.
pub(super) fn names_only(words: &[String], project: &[String]) -> bool {
    words.iter().all(|word| {
        let word = word.as_str();
        is_claim(word)
            || VARIANT_WORDS.contains(&word)
            || GENERIC_WORDS.contains(&word)
            || project.iter().any(|own| own == word)
    })
}

/// A name without what tells its variants apart: `icon-128-dark` and
/// `icon@2x` are both `icon`.
pub(super) fn variant_base(name: &str) -> String {
    let kept: Vec<String> = words(name)
        .into_iter()
        .filter(|word| !VARIANT_WORDS.contains(&word.as_str()))
        .collect();
    kept.join("-")
}
