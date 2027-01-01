//! Cross-process exclusion for a read-modify-write of one file.

use std::fs::OpenOptions;
use std::io;
use std::path::{Path, PathBuf};

/// The extension appended to a file's name for its lock sidecar.
const LOCK_EXTENSION: &str = "lock";

/// The sidecar `path` is locked through: `settings.json` locks
/// `settings.json.lock`. The data file itself is never locked, because it is
/// replaced by rename on every write.
fn lock_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".");
    name.push(LOCK_EXTENSION);
    PathBuf::from(name)
}

/// Run `update` while holding an exclusive lock on `path`'s sidecar, so a
/// read-modify-write of `path` by another process (or thread) waits for this
/// one instead of overwriting it with what it read before. The lock is the
/// operating system's (`LockFileEx` on Windows) and is released when the
/// sidecar handle closes, even if this process dies mid-update.
pub(crate) fn with_file_lock<T>(path: &Path, update: impl FnOnce() -> T) -> io::Result<T> {
    if let Some(directory) = path.parent() {
        std::fs::create_dir_all(directory)?;
    }
    let sidecar = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(lock_path(path))?;
    sidecar.lock()?;
    let result = update();
    drop(sidecar);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    use crate::util::data::file_lock::{lock_path, with_file_lock};

    const WRITERS: usize = 8;
    const ROUNDS: usize = 25;

    #[test]
    fn the_sidecar_sits_beside_the_file() {
        assert_eq!(
            lock_path(std::path::Path::new("dir/settings.json")),
            std::path::Path::new("dir/settings.json.lock")
        );
    }

    /// Writers that each read, pause and write back a counter lose no update
    /// while they go through the lock.
    #[test]
    fn concurrent_read_modify_writes_lose_nothing() {
        let directory = std::env::temp_dir().join(format!("pade-file-lock-{}", std::process::id()));
        let path = Arc::new(directory.join("counter.txt"));
        let in_section = Arc::new(AtomicUsize::new(0));
        let writers: Vec<_> = (0..WRITERS)
            .map(|_| {
                let path = Arc::clone(&path);
                let in_section = Arc::clone(&in_section);
                std::thread::spawn(move || {
                    for _ in 0..ROUNDS {
                        with_file_lock(&path, || {
                            assert_eq!(in_section.fetch_add(1, Ordering::SeqCst), 0);
                            let count: usize = std::fs::read_to_string(&*path)
                                .ok()
                                .and_then(|text| text.parse().ok())
                                .unwrap_or(0);
                            std::thread::yield_now();
                            std::fs::write(&*path, (count + 1).to_string()).expect("write");
                            in_section.fetch_sub(1, Ordering::SeqCst);
                        })
                        .expect("lock");
                    }
                })
            })
            .collect();
        for writer in writers {
            writer.join().expect("writer");
        }
        assert_eq!(
            std::fs::read_to_string(&*path).expect("read"),
            (WRITERS * ROUNDS).to_string()
        );
        std::fs::remove_dir_all(&directory).expect("clean up");
    }
}
