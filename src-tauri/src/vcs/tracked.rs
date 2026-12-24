//! What a project tracks in git, for the watcher: the index files that change
//! whenever its tracked set does, and a deleted file's committed text.

use crate::vcs::{run_git, HEAD_REFERENCE};

/// How deep under `.git/modules` a nested submodule's git folder may sit.
const SUBMODULE_SEARCH_DEPTH: usize = 4;

/// The git index files that record what a project tracks: its own, then each
/// submodule's (git keeps those under `.git/modules/<name>/`). One of them
/// changes whenever a tracked file is staged or committed anywhere in the
/// project, submodules included - the stamp and watch target for anything
/// counting tracked files. Empty outside a git checkout.
pub(crate) fn tracked_set_indexes(project: &std::path::Path) -> Vec<std::path::PathBuf> {
    let git_directory = project.join(".git");
    let own = git_directory.join("index");
    if !own.is_file() {
        return Vec::new();
    }

    let mut indexes = vec![own];
    collect_submodule_indexes(
        &git_directory.join("modules"),
        SUBMODULE_SEARCH_DEPTH,
        &mut indexes,
    );
    indexes
}

fn collect_submodule_indexes(
    directory: &std::path::Path,
    depth_left: usize,
    indexes: &mut Vec<std::path::PathBuf>,
) {
    let is_depth_exhausted = depth_left == 0;
    if is_depth_exhausted {
        return;
    }
    let Ok(entries) = std::fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let index = path.join("index");
        if index.is_file() {
            indexes.push(index);
        }
        collect_submodule_indexes(&path, depth_left - 1, indexes);
    }
}

/// Read a tracked file's committed text after it has disappeared from disk.
/// Used only when the watcher first encounters a path as a deletion and therefore
/// had no opportunity to capture the normal in-memory first-touch baseline.
pub(crate) fn head_file_text(
    cwd: &std::path::Path,
    path: &std::path::Path,
    maximum_bytes: u64,
) -> Option<String> {
    let relative = path.strip_prefix(cwd).ok()?;
    let relative = relative.to_string_lossy().replace('\\', "/");
    let object = format!("{HEAD_REFERENCE}:{relative}");
    let text = run_git(&cwd.to_string_lossy(), &["show", "--no-textconv", &object]).ok()?;
    let within_limit = u64::try_from(text.len()).ok()? <= maximum_bytes;
    (within_limit && !text.contains('\0')).then_some(text)
}

#[cfg(test)]
mod tests {
    use crate::vcs::run_git;
    use crate::vcs::tracked::{head_file_text, tracked_set_indexes};

    #[test]
    fn a_projects_tracked_set_includes_its_submodules_indexes() {
        let project = std::env::temp_dir().join(format!("pade-tracked-set-{}", std::process::id()));
        let submodule = project.join(".git").join("modules").join("companion");
        std::fs::create_dir_all(&submodule).expect("test dirs");
        std::fs::write(project.join(".git").join("index"), "").expect("own index");
        std::fs::write(submodule.join("index"), "").expect("submodule index");

        assert_eq!(
            tracked_set_indexes(&project),
            [project.join(".git").join("index"), submodule.join("index")]
        );
        assert_eq!(
            tracked_set_indexes(&project.join("missing")),
            Vec::<std::path::PathBuf>::new()
        );

        std::fs::remove_dir_all(&project).expect("cleanup");
    }

    #[test]
    fn head_file_text_recovers_a_first_sighting_deletion() {
        let scratch = std::env::temp_dir().join(format!("pade-head-text-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&scratch);
        std::fs::create_dir_all(&scratch).expect("create scratch repository");
        let cwd = scratch.to_string_lossy();
        if run_git(&cwd, &["init", "-q"]).is_err() {
            let _ = std::fs::remove_dir_all(scratch);
            return;
        }

        let file = scratch.join("deleted.txt");
        std::fs::write(&file, "before deletion\n").expect("write tracked file");
        run_git(&cwd, &["add", "deleted.txt"]).expect("stage tracked file");
        run_git(
            &cwd,
            &[
                "-c",
                "user.name=PADE Test",
                "-c",
                "user.email=pade@example.invalid",
                "commit",
                "-qm",
                "baseline",
            ],
        )
        .expect("commit tracked file");
        std::fs::remove_file(&file).expect("delete tracked file");

        assert_eq!(
            head_file_text(&scratch, &file, 1024).as_deref(),
            Some("before deletion\n")
        );
        std::fs::remove_dir_all(scratch).expect("scratch cleanup");
    }
}
