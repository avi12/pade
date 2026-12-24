//! The `WebView2` environment PADE launches its windows into: browser switches
//! (dev-only CDP, opt-in software rendering, the user's regional format) and a
//! per-project user-data folder, all set as environment variables before the
//! first window exists.

/// The value an opt-in environment switch is set to when it is on.
const SWITCH_ON: &str = "1";

/// Whether the opt-in environment switch `variable` is on.
fn is_switch_on(variable: &str) -> bool {
    std::env::var(variable).is_ok_and(|value| value == SWITCH_ON)
}

/// The user's Windows regional format ("Region > Regional format"), as a
/// BCP 47 tag such as `en-IL`. Only a well-formed tag is passed on, since it
/// lands on a browser command line.
fn regional_format() -> Option<String> {
    let locale = crate::util::registry_string(r"HKCU\Control Panel\International", "LocaleName")?;
    let is_well_formed = !locale.is_empty()
        && locale
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-');
    is_well_formed.then_some(locale)
}

/// The `WebView2` browser switches and user-data folder, set as environment
/// before any window (and thus any `WebView2` environment) is created.
pub(crate) fn configure() {
    // Switches the launcher already passed (a smoke test's own debugging port)
    // come first: PADE adds to them, never replaces them.
    let mut browser_arguments: Vec<String> = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS")
        .into_iter()
        .filter(|inherited| !inherited.trim().is_empty())
        .collect();
    // Dev-only and explicit opt-in: CDP lets any local process control the
    // privileged webview, so a normal debug build must not expose it.
    #[cfg(debug_assertions)]
    if is_switch_on("PADE_ENABLE_CDP") {
        browser_arguments.push("--remote-debugging-port=9222 --remote-allow-origins=*".to_string());
    }
    // Opt-in software rendering: when another process saturates the GPU (a
    // game), the webview's composited frames queue behind it and every UI
    // interaction stalls on the commits. `--disable-gpu` renders on the CPU
    // instead, decoupling PADE from the GPU queue entirely - slower frames in
    // absolute terms, but immune to GPU contention.
    let is_software_render_preferred = crate::workspace::load()
        .prefs
        .passthrough
        .get("softwareRender")
        == Some(&serde_json::Value::Bool(true));
    let should_render_in_software =
        is_software_render_preferred || is_switch_on("PADE_SOFTWARE_RENDER");
    if should_render_in_software {
        browser_arguments.push("--disable-gpu".to_string());
    }
    // WebView2 takes its locale - and so every `Intl` date, time and number -
    // from the Windows display language, not the regional format the user
    // picked (English UI with Israeli dates and a 24-hour clock is en-IL).
    if let Some(locale) = regional_format() {
        browser_arguments.push(format!("--lang={locale}"));
    }
    if !browser_arguments.is_empty() {
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            browser_arguments.join(" "),
        );
    }
    // Give this instance its own WebView2 user-data folder, keyed by the launch
    // project, so two projects open in parallel run in separate browser + GPU
    // process trees rather than sharing one (the shared default lets one
    // instance's GPU load compound into the other and trip a DWM reset). Unlike
    // the additional-arguments var above (which appends), WEBVIEW2_USER_DATA_FOLDER
    // *replaces* the folder WebView2 would otherwise derive - the supported way
    // to override it, since `--user-data-dir` as a browser arg is ignored.
    if let Some(folder) = crate::workspace::webview_data_directory() {
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", folder);
    }
}
