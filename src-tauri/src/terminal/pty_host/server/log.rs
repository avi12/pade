//! The host's own diagnostics log, written beside its state file.

use std::path::PathBuf;

/// A host's own diagnostics, in `host.log` beside its state file: a host has no
/// console anyone sees. Started empty on every host start, and written only on
/// connection-level events, so it stays small.
pub(super) struct HostLog {
    pub(super) path: PathBuf,
}

impl HostLog {
    pub(super) fn start(path: PathBuf) -> Self {
        if let Err(error) = std::fs::write(&path, "") {
            eprintln!("[pty-host] cannot start {}: {error}", path.display());
        }
        Self { path }
    }

    pub(super) fn write(&self, message: &str) {
        use std::io::Write;
        let line = format!("{} {message}\n", crate::util::now_milliseconds());
        let appended = std::fs::OpenOptions::new()
            .append(true)
            .open(&self.path)
            .and_then(|mut file| file.write_all(line.as_bytes()));
        if let Err(error) = appended {
            eprintln!("[pty-host] {message} (log unwritable: {error})");
        }
    }
}
