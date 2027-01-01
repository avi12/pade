//! JSON and JSONC files read leniently from disk, and JSON written atomically.

use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;

/// Numbers each temporary file this process writes, so two threads writing
/// the same file never share one.
static NEXT_TEMPORARY: AtomicU64 = AtomicU64::new(0);

/// Write `bytes` to `path` atomically: a temporary file beside it, named by this
/// process and this call so two writers never share one, renamed over it - so a
/// reader never sees half a file.
pub(crate) fn write_atomically(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let call = NEXT_TEMPORARY.fetch_add(1, Ordering::Relaxed);
    let temporary = path.with_extension(format!("{}-{call}.tmp", std::process::id()));
    std::fs::write(&temporary, bytes)?;
    std::fs::rename(&temporary, path)
}

/// [`write_atomically`], of `value` as JSON.
pub(crate) fn write_json_atomically(path: &Path, value: &impl Serialize) -> io::Result<()> {
    let text = serde_json::to_string(value).map_err(io::Error::other)?;
    write_atomically(path, text.as_bytes())
}

/// Parse a JSON file into a `serde_json::Value`, or `None` when it can't be read
/// or isn't valid JSON. The single home for the read-then-parse pair every local
/// credential / auth probe repeats (DRY) - an expected miss (no file, bad JSON)
/// is a plain `None`, never an error to handle.
pub(crate) fn read_json(path: &Path) -> Option<serde_json::Value> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

/// The raw value of the first `"key":"value"` occurrence in `json`, without a
/// full parse - for a JSON line too large or too private to model with serde
/// (a Codex rollout's meta line, a transcript entry) when only a flat string
/// field is wanted. Escaped quotes inside the value are not handled; escaped
/// backslashes come back still escaped, for the caller to undo.
pub(crate) fn json_string_field(json: &str, key: &str) -> Option<String> {
    let marker = format!("\"{key}\":\"");
    let start = json.find(&marker)? + marker.len();
    let end = json[start..].find('"')?;
    Some(json[start..start + end].to_string())
}

/// Read a JSONC file - the dialect Windows Terminal and VS Code write, where
/// `//` and `/* … */` comments and a trailing comma before a closing brace or
/// bracket are all legal. `read_json` is the right reader for strict JSON; this
/// one is for a file a *human* edits, where the comments the vendor's own
/// template ships with would otherwise make the file unreadable.
pub(crate) fn read_jsonc(path: &Path) -> Option<serde_json::Value> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&strip_jsonc_sugar(&raw)).ok()
}

/// Rewrite JSONC as plain JSON: comments dropped, trailing commas dropped, and
/// everything inside a string left exactly as written (a `//` in a URL is not a
/// comment, and neither is a `,` in a label).
pub(in crate::util) fn strip_jsonc_sugar(raw: &str) -> String {
    let mut json = String::with_capacity(raw.len());
    let mut characters = raw.chars().peekable();
    let mut is_in_string = false;
    let mut is_escaped = false;

    while let Some(character) = characters.next() {
        if is_in_string {
            json.push(character);
            if is_escaped {
                is_escaped = false;
            } else {
                let is_backslash = character == '\\';
                if is_backslash {
                    is_escaped = true;
                } else {
                    let is_quote = character == '"';
                    if is_quote {
                        is_in_string = false;
                    }
                }
            }
            continue;
        }

        match character {
            '"' => {
                is_in_string = true;
                json.push(character);
            }
            '/' if characters.peek() == Some(&'/') => {
                // A line comment ends at the newline, which is kept so the rest
                // of the file keeps the line structure the user wrote.
                for skipped in characters.by_ref() {
                    let is_line_break = skipped == '\n';
                    if is_line_break {
                        json.push('\n');
                        break;
                    }
                }
            }
            '/' if characters.peek() == Some(&'*') => {
                characters.next();
                let mut is_after_star = false;
                for skipped in characters.by_ref() {
                    let is_comment_closed = is_after_star && skipped == '/';
                    if is_comment_closed {
                        break;
                    }
                    is_after_star = skipped == '*';
                }
            }
            '}' | ']' => {
                while json.ends_with(char::is_whitespace) {
                    json.pop();
                }
                if json.ends_with(',') {
                    json.pop();
                }
                json.push(character);
            }
            _ => json.push(character),
        }
    }

    json
}
