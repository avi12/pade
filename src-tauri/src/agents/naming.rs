//! Auto-naming for temp workspaces.
//!
//! A throwaway workspace starts life as `temp-<stamp>`. Once the agent has done
//! real work in it, PADE derives a short, human-readable name and stores it as a
//! *display label* - never a disk rename: the live agent process holds the temp
//! dir as its cwd, which Windows locks against rename. The label surfaces in the
//! topbar and the Recent list.
//!
//! Copilot alone names things (`copilot.rs`): a Microsoft Copilot chat as the
//! personal Microsoft account Windows is signed in to. With no account, offline
//! or the day's allowance spent, nothing is renamed - no coding agent's usage is
//! ever spent on a name.

use crate::agents::naming::microsoft_copilot::{naming_pause, NamingPause, NoReply};
use crate::agents::{oneshot_invocation, program};
use crate::util::off_worker_or_default;
use std::path::Path;
use std::time::Duration;

use crate::util::is_noise_directory;
use crate::util::validated::{Identifier, PathText};

/// Suggest a name for the workspace at `path`. Read-only; returns `None` when
/// nothing can be derived. Runs the (possibly slow) chat off the UI thread.
#[tauri::command]
pub(crate) async fn project_autoname(path: PathText) -> Option<String> {
    off_worker_or_default(move || autoname(path.as_str())).await
}

/// Suggest a short display name for a live agent *session* from its recent
/// terminal transcript. Returns `None` until there is enough conversation to be
/// meaningful. Reads the transcript from the PTY layer so the caller only passes
/// the id.
#[tauri::command]
pub(crate) async fn session_generate_name(
    window: tauri::WebviewWindow,
    id: Identifier,
    host: tauri::State<'_, crate::terminal::pty_host::client::HostClient>,
) -> Result<Option<SessionName>, String> {
    let transcript =
        crate::terminal::pty::transcript_of(&host, window.label(), id.as_str()).await?;
    Ok(off_worker_or_default(move || session_name(&transcript)).await)
}

/// What asking for a session's name came to, when it came to anything.
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "kind", content = "name", rename_all = "camelCase")]
pub(crate) enum SessionName {
    Named(String),
    /// Copilot's free chats are used up: nothing is named until they come back.
    AllowanceSpent,
    /// Copilot was asked and gave nothing a name can be made of. Asking again
    /// about the same thing would only spend another chat.
    Unusable,
}

/// The pause on naming while Copilot's free chats are used up, `None` when
/// there is none. Costs no chat to ask.
#[tauri::command]
pub(crate) fn session_naming_pause() -> Option<NamingPause> {
    naming_pause()
}

/// Minimum transcript length before a session name is worth generating.
const MINIMUM_SESSION_NAME_INPUT_LENGTH: usize = 40;

/// How long to let a chat or a headless agent run before giving up - one home
/// for the timeout naming and the dashboard's summaries share.
pub(crate) const NAME_TIMEOUT: Duration = Duration::from_secs(30);

/// How much of a session's transcript tail a naming prompt carries.
const SESSION_PROMPT_TAIL_BYTES: usize = 4000;
/// How many of a workspace's files a project-naming prompt lists.
const PROMPT_FILE_COUNT: usize = 12;
/// The bounds a name is held to: at most this many words and characters, at
/// least this many characters.
const MAXIMUM_NAME_WORDS: usize = 4;
const MAXIMUM_NAME_LENGTH: usize = 40;
const MINIMUM_NAME_LENGTH: usize = 2;
/// The closing instruction every naming prompt ends with.
const REPLY_INSTRUCTION: &str = "Reply with ONLY the name - no quotes, no explanation.";

fn session_name(transcript: &str) -> Option<SessionName> {
    // A fullscreen-TUI agent (Claude, Codex, opencode) repaints its ENTIRE
    // screen on every tick, so the raw tail is one frame - status bar, spinner,
    // key hints - stamped dozens of times, drowning the actual conversation. That
    // is how a job-search session got named "terminal-loading-animation": the
    // namer saw mostly the loading chrome. Collapse to distinct content lines
    // first so the namer reads what was SAID, not one frame's UI amplified.
    let readable = readable_transcript(transcript);
    let is_too_little_input = readable.len() < MINIMUM_SESSION_NAME_INPUT_LENGTH;
    if is_too_little_input {
        return None;
    }

    let reply = microsoft_copilot::suggest_session_name(&readable);
    // A spent allowance is learnt from the very chat that is refused.
    if naming_pause().is_some() {
        return Some(SessionName::AllowanceSpent);
    }
    named_from(reply)
}

/// What a chat's reply names the session, `None` when no chat was spent and
/// asking again later costs nothing.
fn named_from(reply: Result<String, NoReply>) -> Option<SessionName> {
    match reply {
        Ok(raw) => Some(sanitize(&raw).map_or(SessionName::Unusable, SessionName::Named)),
        Err(NoReply::Unusable) => Some(SessionName::Unusable),
        Err(NoReply::NotAsked) => None,
    }
}

/// Collapse a fullscreen-TUI transcript to its distinct content lines, in
/// first-seen order. An alt-screen agent repaints the whole screen each tick, so
/// the raw stream is the same frame repeated - keeping each trimmed line once
/// removes that repaint amplification (the static chrome and the spinner appear
/// a single time) and leaves the variety of what was actually said.
pub(crate) fn readable_transcript(transcript: &str) -> String {
    let mut seen = std::collections::HashSet::new();
    let mut lines = Vec::new();
    for line in transcript.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if seen.insert(trimmed) {
            lines.push(trimmed);
        }
    }
    lines.join("\n")
}

/// The trailing `maximum_length` bytes of `text`, snapped to a char boundary - most recent
/// context matters most and keeps the prompt bounded.
pub(crate) fn tail(text: &str, maximum_length: usize) -> &str {
    let is_short_enough = text.len() <= maximum_length;
    if is_short_enough {
        return text;
    }
    let mut start = text.len() - maximum_length;
    loop {
        let is_inside_character = start < text.len() && !text.is_char_boundary(start);
        if !is_inside_character {
            break;
        }

        start += 1;
    }
    &text[start..]
}

pub(crate) fn session_naming_prompt(transcript: &str) -> String {
    let mut prompt = String::from(
        "Below is the recent terminal transcript of a coding-agent session. Ignore the terminal \
         interface itself - spinners, loading/progress indicators, status bars, key hints, token \
         counts, borders. Name the underlying task or topic the user and agent are working on. \
         Suggest a concise, descriptive name in kebab-case (2-4 lowercase words joined by hyphens) \
         capturing what the session is about.\n\n---\n",
    );
    prompt.push_str(tail(transcript, SESSION_PROMPT_TAIL_BYTES));
    prompt.push_str("\n---\n\n");
    prompt.push_str(REPLY_INSTRUCTION);
    prompt
}

/// Ask the installed agents headlessly, `preferred` first, and return the first
/// reply `accept` keeps - the dashboard summaries' fallback after Copilot, so one
/// agent with no headless mode, or one that fails, hands the prompt to the next
/// installed LLM.
pub(crate) fn first_agent_reply(
    preferred: &str,
    prompt: &str,
    accept: impl Fn(&str) -> Option<String>,
) -> Option<String> {
    crate::agents::headless_agents(preferred).find_map(|agent| {
        let arguments = oneshot_invocation(agent)?;
        let executable = program(agent)?;
        run_agent_reply(&executable, arguments, prompt.to_string()).and_then(|raw| accept(&raw))
    })
}

fn autoname(path: &str) -> Option<String> {
    // Only ever name PADE's own workspaces - never walk a real project's tree.
    if !crate::workspace::is_owned(path) {
        return None;
    }
    let files = gather_files(Path::new(path));
    if files.is_empty() {
        return None;
    }
    let reply = microsoft_copilot::run_chat(&naming_prompt(&files)).ok()?;
    sanitize(&reply)
}

/// Collect up to a bounded set of the workspace's files as relative paths,
/// skipping dotfiles and build/dep noise.
fn gather_files(directory: &Path) -> Vec<String> {
    const MAXIMUM_FILES: usize = 40;
    const MAXIMUM_DEPTH: u8 = 2;
    let mut files = Vec::new();
    let mut stack = vec![(directory.to_path_buf(), 0u8)];
    while let Some((current_directory, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&current_directory) else {
            continue;
        };
        for entry in entries.flatten() {
            let is_file_limit_reached = files.len() >= MAXIMUM_FILES;
            if is_file_limit_reached {
                return files;
            }
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if is_noise_directory(&name) {
                continue;
            }
            let path = entry.path();
            if path.is_dir() {
                let is_within_depth = depth < MAXIMUM_DEPTH;
                if is_within_depth {
                    stack.push((path, depth + 1));
                }
                continue;
            }
            if let Ok(relative_path) = path.strip_prefix(directory) {
                files.push(relative_path.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    files
}

fn naming_prompt(files: &[String]) -> String {
    let list = files
        .iter()
        .take(PROMPT_FILE_COUNT)
        .map(String::as_str)
        .collect::<Vec<_>>()
        .join(
            "
",
        );
    let mut prompt = String::from(
        "Suggest a concise, descriptive project name in kebab-case (2-4 lowercase          words joined by hyphens) for a codebase containing these files:
",
    );
    prompt.push_str(&list);
    prompt.push_str(
        "

",
    );
    prompt.push_str(REPLY_INSTRUCTION);
    prompt
}

/// Run an agent CLI headless, `command arguments… prompt`, and return its whole
/// reply within [`NAME_TIMEOUT`].
pub(crate) fn run_agent_reply(
    command: &Path,
    arguments: &[&str],
    prompt: String,
) -> Option<String> {
    let mut process = crate::util::command(command);
    process.args(arguments).arg(prompt);
    crate::util::capture_within(process, NAME_TIMEOUT)
        .filter(|run| run.is_success)
        .map(|run| run.stdout)
}

// ── Sanitizer (shared) ──────────────────────────────────────────────────────

/// Normalize a raw candidate to a short, lower-case, hyphen-joined label in any
/// script. `None` if nothing usable survives. Only letters, digits, their
/// combining marks and Hebrew's geresh marks come through, so a name is also
/// safe as a folder name. Shared with `workspace_set_label`, which runs every
/// auto-name through it (a label the user types in PADE is kept as typed
/// instead).
pub(crate) fn sanitize(raw: &str) -> Option<String> {
    let first = raw.trim().lines().next().unwrap_or("").to_lowercase();
    let mut kebab = String::with_capacity(first.len());
    // Invisible direction and joining controls are dropped rather than turned
    // into hyphens: they sit inside and around right-to-left words.
    for character in first.chars().filter(|character| !is_invisible(*character)) {
        let continues_a_word = !kebab.is_empty() && !kebab.ends_with('-');
        let is_mark_of_the_word = continues_a_word && is_within_word(character);
        let is_kept = character.is_alphanumeric() || is_mark_of_the_word;
        if is_kept {
            kebab.push(character);
        } else if continues_a_word {
            kebab.push('-');
        }
    }
    // Cap the word count, then the length in characters.
    let name: String = kebab
        .split('-')
        .filter(|part| !part.is_empty())
        .take(MAXIMUM_NAME_WORDS)
        .collect::<Vec<_>>()
        .join("-")
        .chars()
        .take(MAXIMUM_NAME_LENGTH)
        .collect();
    let name = name.trim_end_matches('-');
    (name.chars().count() >= MINIMUM_NAME_LENGTH).then(|| name.to_string())
}

/// Zero-width characters and the Unicode bidirectional controls.
fn is_invisible(character: char) -> bool {
    matches!(
        character,
        '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}'
            | '\u{2060}'..='\u{2069}' | '\u{feff}'
    )
}

/// What belongs inside a word without being a letter or digit: the combining
/// marks `is_alphanumeric` leaves out (accents, Hebrew and Arabic points,
/// Indic and Thai vowel killers and tones, kana voicing) and Hebrew's geresh
/// and gershayim.
fn is_within_word(character: char) -> bool {
    matches!(
        character,
        '\u{0300}'..='\u{036f}'
            | '\u{0591}'..='\u{05bd}'
            | '\u{05bf}' | '\u{05c1}' | '\u{05c2}' | '\u{05c4}' | '\u{05c5}' | '\u{05c7}'
            | '\u{05f3}' | '\u{05f4}'
            | '\u{0610}'..='\u{061a}' | '\u{064b}'..='\u{065f}' | '\u{06d6}'..='\u{06ed}'
            | '\u{093c}' | '\u{094d}' | '\u{09bc}' | '\u{09cd}' | '\u{0a3c}' | '\u{0a4d}'
            | '\u{0abc}' | '\u{0acd}' | '\u{0b3c}' | '\u{0b4d}' | '\u{0bcd}' | '\u{0c4d}'
            | '\u{0ccd}' | '\u{0d4d}' | '\u{0dca}'
            | '\u{0e47}'..='\u{0e4e}'
            | '\u{3099}' | '\u{309a}'
    )
}

pub(crate) mod microsoft_copilot;

#[cfg(test)]
mod tests;
