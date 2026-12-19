//! Saving a temp workspace as a real project: the destination root, the copy that skips dependencies, and the rename.

use crate::util::off_worker;
use crate::util::validated::PathText;
use crate::workspace::provision;
use crate::workspace::recents::record_recent;
use crate::workspace::refs;
use crate::workspace::relocate::relocate_folder;
use crate::workspace::relocate::MovedLabel;
use crate::workspace::roots::canonical_path;
use crate::workspace::roots::FolderName;
use crate::workspace::store::load;
use crate::workspace::store::update_settings;
use crate::workspace::store::Settings;
use crate::workspace::temp::require_ade_owned;
use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::AppHandle;

/// Resolve which saved root a save/promote lands in. `Some(chosen)` must match
/// one of `settings.roots` (compared canonically); `None` falls back to the
/// primary root (`roots[0]`). Shared by `workspace_rename` and
/// `workspace_save_migrate` so the two can't resolve the destination differently.
pub(super) fn resolve_save_root(
    settings: &Settings,
    root: Option<String>,
) -> Result<String, String> {
    match root {
        Some(chosen) => {
            let chosen = canonical_path(&chosen);
            settings
                .roots
                .iter()
                .find(|saved| canonical_path(saved) == chosen)
                .ok_or_else(|| "the chosen destination is not a saved root".to_string())
                .cloned()
        }
        None => settings
            .roots
            .first()
            .ok_or_else(|| {
                "add a root folder first - rename saves into the primary root".to_string()
            })
            .cloned(),
    }
}

/// Rename a temp workspace, promoting it into a saved project root under the new
/// name - turning it into a real project. `root` picks which saved root receives
/// it (it must be one of `settings.roots`); omitted, the primary root
/// (`roots[0]`) is used.
#[tauri::command]
pub(crate) async fn workspace_rename(
    app: AppHandle,
    from: PathText,
    new_name: FolderName,
    root: Option<PathText>,
) -> Result<String, String> {
    off_worker(move || {
        let from = String::from(from);
        let settings = load();
        require_ade_owned(&settings, &from, "renamed")?;
        let root = resolve_save_root(&settings, root.map(String::from))?;
        let destination = new_name.path_in(Path::new(&root));
        relocate_folder(&app, &from, &destination, MovedLabel::Drop)
    })
    .await
}

/// The outcome of saving a temp workspace by copy-migration: where the new real
/// project landed, plus the command that restores the dependency directories the
/// copy skipped (or `null` when nothing needs reinstalling).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveMigration {
    /// The new project's absolute path.
    path: String,
    /// The install command to restore skipped dependencies in a task pane, or
    /// null when nothing needs reinstalling.
    install: Option<String>,
}

/// What saving does when the chosen folder already exists.
#[derive(Deserialize, Default, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ExistingFolder {
    /// Fail: the name is taken.
    #[default]
    Refuse,
    /// Fold the temp's files and agent memories into the folder as it stands.
    Merge,
}

/// Recursively copy `from` into `to`, skipping any directory whose name is a
/// re-downloadable dependency directory (`node_modules`, `.venv`, …) - those are
/// large and machine-specific, and get reinstalled afterwards. Everything else
/// (`.git`, sources, build output) is copied verbatim, tree structure preserved.
/// A file `to` already has is never overwritten, so a merge keeps the project's
/// own version. Symlinks are copied as plain files (via `std::fs::copy`, which
/// follows the link) so a symlinked directory can never send this into an
/// infinite loop.
pub(super) fn copy_tree_skipping_dependencies(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        let source = entry.path();
        let target = to.join(&name);
        let file_type = entry.file_type()?;

        if file_type.is_dir() {
            let is_dependency = name
                .to_str()
                .is_some_and(provision::is_dependency_directory);
            if is_dependency {
                continue;
            }
            copy_tree_skipping_dependencies(&source, &target)?;
            continue;
        }

        if target.exists() {
            continue;
        }
        std::fs::copy(&source, &target)?;
    }
    Ok(())
}

/// Save a temp workspace as a real project by COPYING it into a saved root under
/// `new_name`, rather than renaming it - on Windows PADE's own recursive watcher
/// holds the temp directory open, so a `rename`/move fails with a sharing
/// violation, but reads are unaffected. The copy skips re-downloadable dependency
/// directories; the returned `install` command restores them in a task pane. The
/// destination becomes a plain real project (not marked owned/temp); the temp is
/// left in place for the frontend to delete separately after it opens the copy.
/// A destination that already exists is refused unless `on_existing` is
/// `merge`, which folds the temp into it: its files are added beside the
/// project's own, and every agent's memory of the temp joins the project's.
#[tauri::command]
pub(crate) async fn workspace_save_migrate(
    from: PathText,
    new_name: FolderName,
    root: Option<PathText>,
    on_existing: Option<ExistingFolder>,
) -> Result<SaveMigration, String> {
    off_worker(move || {
        let from = String::from(from);
        let settings = load();
        require_ade_owned(&settings, &from, "saved")?;
        let root = resolve_save_root(&settings, root.map(String::from))?;
        let destination = new_name.path_in(Path::new(&root));
        let destination_string = destination.to_string_lossy().into_owned();
        let existing = Path::new(&destination_string);
        if existing.exists() {
            let is_merge = on_existing == Some(ExistingFolder::Merge);
            if !is_merge {
                return Err("a project with that name already exists there".into());
            }
            if !existing.is_dir() {
                return Err("that name is a file, not a folder".into());
            }
        }

        copy_tree_skipping_dependencies(Path::new(&from), &destination)
            .map_err(|error| error.to_string())?;

        let install = provision::detect_install(Path::new(&destination_string));

        // Re-point external tools (agent memory, IDE recents) at the copied project -
        // best-effort, independent of the settings bookkeeping below. The temp is NOT
        // moved: it stays owned/labeled until the frontend deletes it.
        refs::update_references(&from, &destination_string, &|_| {});
        update_settings(|settings| {
            record_recent(settings, &destination_string);
            // The chosen folder name is the real project's authoritative display name;
            // drop any stale label carried from the temp so it can't shadow it.
            settings.labels.remove(&destination_string);
            Ok(())
        })?;

        Ok(SaveMigration {
            path: destination_string,
            install,
        })
    })
    .await
}
