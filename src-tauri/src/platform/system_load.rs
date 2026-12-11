//! The machine's memory and CPU use, for the resource headroom (the frontend
//! polls it and tells agents to fan out less while the machine is short).

use std::sync::Mutex;

use serde::Serialize;
use system_load::CpuTimes;

/// How much of the machine is in use right now.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SystemLoad {
    /// Physical memory in use, as a whole percent.
    memory_used_percent: u8,
    /// CPU busy since the last reading, as a whole percent; `None` on the first
    /// reading, which has nothing to compare with.
    cpu_busy_percent: Option<u8>,
}

/// The last CPU reading, which the next one is measured against.
#[derive(Default)]
pub(crate) struct CpuSampler(Mutex<Option<CpuTimes>>);

impl CpuSampler {
    /// The busy share since the previous call, remembering this reading.
    fn busy_percent(&self) -> Result<Option<u8>, String> {
        let now = system_load::cpu_times().map_err(|error| error.to_string())?;
        let mut last = self.0.lock().map_err(|error| error.to_string())?;
        let busy = last.and_then(|earlier| now.busy_percent_since(earlier));
        *last = Some(now);
        Ok(busy)
    }
}

// `async`: two system calls, but a synchronous command runs on the MAIN thread.
#[tauri::command]
pub(crate) async fn system_load(
    sampler: tauri::State<'_, CpuSampler>,
) -> Result<SystemLoad, String> {
    Ok(SystemLoad {
        memory_used_percent: system_load::memory_used_percent()
            .map_err(|error| error.to_string())?,
        cpu_busy_percent: sampler.busy_percent()?,
    })
}
