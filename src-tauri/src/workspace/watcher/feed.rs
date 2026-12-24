//! Feed commands: watch status, diffs, previews and ignore checks.

use crate::platform::preview::image_mime_type;
use crate::platform::preview::video_preview;
use crate::platform::preview::FeedImage;
use crate::platform::preview::FeedVideo;
use crate::platform::preview::MAXIMUM_IMAGE_BYTES;
use crate::util::off_worker;
use crate::util::validated::PathText;
use crate::workspace::watcher::change::authorize_path;
use crate::workspace::watcher::change::read_authorized_file;
use crate::workspace::watcher::change::read_preview_text;
use crate::workspace::watcher::ignore::is_git_metadata;
use crate::workspace::watcher::registry::owning_project;
use crate::workspace::watcher::registry::window_watches;
use crate::workspace::watcher::registry::ProjectWatch;
use crate::workspace::watcher::registry::WatcherState;
use serde::Serialize;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::State;
use tauri::WebviewWindow;

/// What one held project's Change Feed watch is doing right now - the panel states it
/// verbatim when the feed is empty, so "nothing has changed yet" is never
/// mistaken for "nothing is being watched".
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WatchStatus {
    /// The root the watch is armed on; `None` when this window doesn't watch it.
    root: Option<String>,
    /// Epoch ms the watch was armed - the feed holds nothing from before it.
    armed_at: Option<u64>,
    /// Changes surfaced to this window since arming.
    surfaced: u64,
    /// Changes the ignore rules marked as ignored since arming. A climbing count
    /// under an empty feed says the watch is alive and the rules hide everything.
    ignored: u64,
    /// Whether the watched root has ignore rules (see `IgnoreRules::has_rules`):
    /// the feed offers its "hide ignored" switch only then. Re-read after
    /// `feed://ignore-changed`, which fires when a `.gitignore` is created,
    /// edited or deleted.
    has_gitignore: bool,
}

/// The live watch state of `root` in this window (see [`WatchStatus`]); the
/// default, empty status when the window doesn't watch that root. Whether the
/// root has ignore rules can be a filesystem check, so it runs off the async
/// workers.
#[tauri::command]
pub(crate) async fn watch_status(
    window: WebviewWindow,
    state: State<'_, WatcherState>,
    root: PathText,
) -> Result<WatchStatus, String> {
    let Some(watch) =
        window_watches(&state, window.label()).and_then(|watches| watches.find(root.as_str()))
    else {
        return Ok(WatchStatus::default());
    };
    off_worker(move || {
        Ok(WatchStatus {
            root: Some(watch.root.to_string_lossy().into_owned()),
            armed_at: Some(watch.armed_at),
            surfaced: watch.surfaced.load(Ordering::Relaxed),
            ignored: watch.ignored.load(Ordering::Relaxed),
            has_gitignore: watch.ignore_rules.has_rules(),
        })
    })
    .await
}

/// The window's project watch that owns `path` (see [`WindowWatches::owner_of`]).
pub(super) fn owning_watch(
    state: &WatcherState,
    label: &str,
    path: &Path,
) -> Option<Arc<ProjectWatch>> {
    window_watches(state, label)?.owner_of(path)
}

/// The two texts a Change Feed card diffs: the session's first-touch baseline and
/// the file's current content. The frontend renders the unified diff from these.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FeedDiff {
    /// First-touch baseline content (empty for a file created this session).
    before: String,
    /// Current on-disk content (empty when the file is now deleted).
    after: String,
}

/// The session-baseline diff inputs for `path`: its first-touch baseline
/// (`before`) and current on-disk content (`after`). `None` when no baseline was
/// captured this session, or when the baseline or the current file is binary /
/// over the size cap - the card then shows "No preview available". Git-independent
/// by construction, so an untracked or ignored file previews like any other, and a
/// file deleted after being touched shows its baseline as a full removal.
#[tauri::command]
pub(crate) async fn feed_diff(
    window: WebviewWindow,
    state: State<'_, WatcherState>,
    path: PathText,
) -> Result<Option<FeedDiff>, String> {
    let Some(watch) = owning_watch(&state, window.label(), path.as_ref()) else {
        return Ok(None);
    };
    off_worker(move || {
        let file: &Path = path.as_ref();
        let before = {
            let baselines = watch.baselines.lock().map_err(|error| error.to_string())?;
            let Some(Some(text)) = baselines.get(file) else {
                return Ok(None);
            };
            text.clone()
        };

        let after = match read_preview_text(&watch.canonical_root, file) {
            Ok(Some(text)) => text,
            Ok(None) => String::new(),
            Err(()) => return Ok(None),
        };

        Ok(Some(FeedDiff { before, after }))
    })
    .await
}

/// The current text of a watched `path`, for the Change Feed's markdown/HTML
/// Preview toggle: the same UTF-8, size-capped read [`feed_diff`] uses for its
/// `after`, but handed over on its own so the Preview renders the file as it is
/// now (the diff is baseline→current; the preview is just current). `None` when
/// the path was not surfaced by this window's watch this session (so the command
/// can't be turned into an arbitrary file reader), is gone, or is binary / over
/// [`MAXIMUM_PREVIEW_BYTES`] - the card then keeps its diff and offers no preview.
#[tauri::command]
pub(crate) async fn feed_text(
    window: WebviewWindow,
    state: State<'_, WatcherState>,
    path: PathText,
) -> Result<Option<String>, String> {
    let Some(watch) = owning_watch(&state, window.label(), path.as_ref()) else {
        return Ok(None);
    };
    off_worker(move || {
        let file: &Path = path.as_ref();
        if !was_surfaced(&watch, file)? {
            return Ok(None);
        }
        Ok(read_preview_text(&watch.canonical_root, file)
            .ok()
            .flatten())
    })
    .await
}

/// Whether this window's watch surfaced `path` this session (it holds a
/// baseline entry for it). The gate every preview command passes first, so none
/// of them can be turned into a reader of an arbitrary file off disk.
pub(super) fn was_surfaced(watch: &ProjectWatch, path: &Path) -> Result<bool, String> {
    let baselines = watch.baselines.lock().map_err(|error| error.to_string())?;
    Ok(baselines.contains_key(path))
}

/// The inline image preview for `path`: its bytes as a base64 `data:` URL tagged
/// with the extension's MIME type. `None` when `path` is not a previewable image,
/// was not surfaced by this window's watch this session, is missing / not a
/// regular file, or is larger than [`MAXIMUM_IMAGE_BYTES`] - the card then falls back
/// to its text summary. Reads the CURRENT bytes (what the image is now); a
/// before/after for a modified image is a deliberate non-goal here. Gated on a
/// captured baseline like `feed_diff`, so the command can't base64 an arbitrary
/// file off disk.
#[tauri::command]
pub(crate) async fn feed_image(
    window: WebviewWindow,
    state: State<'_, WatcherState>,
    path: PathText,
) -> Result<Option<FeedImage>, String> {
    let Some(watch) = owning_watch(&state, window.label(), path.as_ref()) else {
        return Ok(None);
    };
    off_worker(move || {
        let file: &Path = path.as_ref();
        if !was_surfaced(&watch, file)? {
            return Ok(None);
        }

        if image_mime_type(file).is_none() {
            return Ok(None);
        }
        let Ok(Some(bytes)) =
            read_authorized_file(&watch.canonical_root, file, MAXIMUM_IMAGE_BYTES)
        else {
            return Ok(None);
        };

        Ok(FeedImage::from_bytes(file, &bytes))
    })
    .await
}

/// The video preview for `path`: its opening seconds transcoded by ffmpeg into a
/// small MP4 (see [`crate::platform::preview::media`]). `None` when `path` is not a video, was not
/// surfaced by this window's watch this session, is gone, or ffmpeg couldn't
/// read it. Gated and root-confined exactly like [`feed_image`].
#[tauri::command]
pub(crate) async fn feed_video(
    window: WebviewWindow,
    state: State<'_, WatcherState>,
    path: PathText,
) -> Result<Option<FeedVideo>, String> {
    let Some(watch) = owning_watch(&state, window.label(), path.as_ref()) else {
        return Ok(None);
    };
    let source = off_worker(move || {
        let file: &Path = path.as_ref();
        let is_not_surfaceable =
            !crate::platform::preview::media::is_video(file) || !was_surfaced(&watch, file)?;
        if is_not_surfaceable {
            return Ok(None);
        }
        Ok(authorize_path(&watch.canonical_root, file).ok().flatten())
    })
    .await?;
    let Some(source) = source else {
        return Ok(None);
    };

    video_preview(source).await
}

/// The subset of `paths` the current ignore policy excludes - how the frontend
/// re-marks the Change Feed it already holds after `feed://ignore-changed`:
/// each held event's ignored flag follows the new rules, so a path the project
/// starts or stops ignoring hides or reappears at once. Each path is judged by
/// the rules of the held project that owns it.
#[tauri::command]
pub(crate) async fn feed_ignored(
    window: WebviewWindow,
    state: State<'_, WatcherState>,
    paths: Vec<PathText>,
) -> Result<Vec<String>, String> {
    let projects =
        window_watches(&state, window.label()).map_or_default(|watches| watches.snapshot());
    off_worker(move || {
        Ok(paths
            .into_iter()
            .map(String::from)
            .filter(|candidate| {
                let path = Path::new(candidate);
                is_git_metadata(path)
                    || owning_project(&projects, path)
                        .is_some_and(|project| project.ignore_rules.excludes(path))
            })
            .collect())
    })
    .await
}
