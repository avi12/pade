//! The one way a command moves blocking work (processes, network, filesystem)
//! onto the blocking pool, so it holds neither the main thread nor an async
//! worker.

/// Run fallible `work` on the blocking pool; a worker that dies reads as an
/// error like any other.
pub(crate) async fn off_worker<Output: Send + 'static>(
    work: impl FnOnce() -> Result<Output, String> + Send + 'static,
) -> Result<Output, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

/// Run `work` on the blocking pool for an answer whose empty value already means
/// "nothing to report", which is also what a worker that dies answers.
pub(crate) async fn off_worker_or_default<Output: Default + Send + 'static>(
    work: impl FnOnce() -> Output + Send + 'static,
) -> Output {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .unwrap_or_default()
}
