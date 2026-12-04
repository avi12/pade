//! Deleting a handoff document a project kept for a continued session.

use crate::util::off_worker;
use crate::util::validated::checked_text;
use crate::util::validated::PathText;
use std::path::Path;

/// The name prefix and extension of every doc auto-handoff writes.
pub(super) const HANDOFF_DOC_PREFIX: &str = "continue-";

pub(super) const HANDOFF_DOC_EXTENSION: &str = "md";

checked_text!(
    /// A handoff doc's file name: `continue-*.md`, never a path.
    HandoffDocName,
    check_handoff_doc_name
);

fn check_handoff_doc_name(name: &str) -> Result<(), &'static str> {
    let is_handoff_doc = name.starts_with(HANDOFF_DOC_PREFIX)
        && Path::new(name)
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case(HANDOFF_DOC_EXTENSION))
        && !name.contains(['/', '\\', '\0']);
    if is_handoff_doc {
        Ok(())
    } else {
        Err("only a continue-*.md handoff doc can be deleted")
    }
}

/// Delete a consumed auto-handoff doc. The one file-deletion seam the frontend
/// has, so it can only ever remove what auto-handoff itself created: a bare
/// `continue-*.md` name (no path separators) directly inside `dir`. A doc that
/// is already gone is fine - the goal is its absence.
#[tauri::command]
pub(crate) async fn handoff_doc_delete(
    directory: PathText,
    name: HandoffDocName,
) -> Result<(), String> {
    off_worker(move || {
        let path = Path::new(directory.as_str()).join(name.as_ref());
        if path.exists() {
            std::fs::remove_file(&path).map_err(|error| error.to_string())?;
        }
        Ok(())
    })
    .await
}
