//! A forgiving read of manifests and config files - just enough to find the one
//! tag, attribute, literal or line that names an icon.

/// One opening tag, with the text that follows it up to the next tag.
#[derive(Debug)]
pub(super) struct Element {
    name: String,
    attributes: Vec<(String, String)>,
    pub(super) text: String,
}

impl Element {
    pub(super) fn is_named(&self, name: &str) -> bool {
        self.name.eq_ignore_ascii_case(name)
    }

    pub(super) fn attribute(&self, name: &str) -> Option<&str> {
        self.attributes
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }
}

fn without_comments(text: &str) -> String {
    let mut kept = String::with_capacity(text.len());
    let mut rest = text;
    while let Some((before, comment)) = rest.split_once("<!--") {
        kept.push_str(before);
        rest = comment.split_once("-->").map_or("", |(_, after)| after);
    }
    kept.push_str(rest);
    kept
}

/// Every opening tag of an HTML or XML `text`, in order.
pub(super) fn elements(text: &str) -> Vec<Element> {
    without_comments(text)
        .split('<')
        .skip(1)
        .filter(|chunk| !chunk.starts_with(['/', '!', '?']))
        .map(element)
        .collect()
}

fn element(chunk: &str) -> Element {
    let name_end = chunk
        .find(|character: char| character.is_whitespace() || matches!(character, '/' | '>'))
        .unwrap_or(chunk.len());
    let (name, mut rest) = chunk.split_at(name_end);
    let mut attributes = Vec::new();
    loop {
        rest = rest
            .trim_start_matches(|character: char| character.is_whitespace() || character == '/');
        let is_tag_closed = rest.is_empty() || rest.starts_with('>');
        if is_tag_closed {
            break;
        }
        let key_end = rest
            .find(|character: char| {
                character.is_whitespace() || matches!(character, '=' | '>' | '/')
            })
            .unwrap_or(rest.len());
        let (key, after_key) = rest.split_at(key_end);
        let Some(written) = after_key.trim_start().strip_prefix('=') else {
            rest = after_key;
            continue;
        };
        let (value, after_value) = attribute_value(written.trim_start());
        attributes.push((key.to_string(), value.to_string()));
        rest = after_value;
    }
    Element {
        name: name.to_string(),
        attributes,
        text: rest
            .strip_prefix('>')
            .unwrap_or_default()
            .trim()
            .to_string(),
    }
}

/// An attribute's value, quoted or bare, and what follows it.
fn attribute_value(written: &str) -> (&str, &str) {
    for quote in ['"', '\''] {
        if let Some(quoted) = written.strip_prefix(quote) {
            return quoted.split_once(quote).unwrap_or((quoted, ""));
        }
    }
    let end = written
        .find(|character: char| character.is_whitespace() || character == '>')
        .unwrap_or(written.len());
    written.split_at(end)
}

/// Every one-line quoted string literal of a script PADE reads without running.
pub(super) fn quoted_strings(text: &str) -> Vec<&str> {
    let mut strings = Vec::new();
    for line in text.lines() {
        let mut rest = line;
        while let Some((_, opened)) = rest.split_once(['"', '\'', '`']) {
            let quote = rest
                .chars()
                .find(|character| matches!(character, '"' | '\'' | '`'));
            let Some((string, after)) = quote.and_then(|quote| opened.split_once(quote)) else {
                rest = opened;
                continue;
            };
            strings.push(string);
            rest = after;
        }
    }
    strings
}

/// The values written after `key:` or `key=` at the start of a line of a YAML
/// file or script, unquoted.
pub(super) fn line_values<'text>(text: &'text str, key: &str) -> Vec<&'text str> {
    text.lines()
        .filter_map(|line| {
            let after = line.trim_start().strip_prefix(key)?.trim_start();
            let value = after.strip_prefix([':', '='])?.trim();
            let value = value
                .trim_end_matches([',', ')'])
                .trim_matches(['"', '\'', '[', ']']);
            (!value.is_empty()).then_some(value)
        })
        .collect()
}
