// Rebuild when the shared target dir last served another checkout (.cargo/config.toml)
const _: Option<&str> = option_env!("PADE_CHECKOUT");

mod agents;
mod calendar;
pub mod pacing;
mod platform;
mod presence;
mod terminal;
#[cfg(test)]
mod test_support;
mod update;
mod usage;
mod util;
mod vcs;
mod workspace;

use tauri::Manager;

/// The value an opt-in environment switch is set to when it is on.
#[cfg(windows)]
const SWITCH_ON: &str = "1";

/// Whether the opt-in environment switch `variable` is on.
#[cfg(windows)]
fn is_switch_on(variable: &str) -> bool {
    std::env::var(variable).is_ok_and(|value| value == SWITCH_ON)
}

/// The user's Windows regional format ("Region > Regional format"), as a
/// BCP 47 tag such as `en-IL`. Only a well-formed tag is passed on, since it
/// lands on a browser command line.
#[cfg(windows)]
fn regional_format() -> Option<String> {
    let locale = util::registry_string(r"HKCU\Control Panel\International", "LocaleName")?;
    let is_well_formed = !locale.is_empty()
        && locale
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-');
    is_well_formed.then_some(locale)
}

/// The `WebView2` browser switches and user-data folder, set as environment
/// before any window (and thus any `WebView2` environment) is created.
#[cfg(windows)]
fn configure_webview2_environment() {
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
    // instead, decoupling ADE from the GPU queue entirely - slower frames in
    // absolute terms, but immune to GPU contention.
    let is_software_render_preferred = workspace::load().prefs.passthrough.get("softwareRender")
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
    if let Some(folder) = workspace::webview_data_directory() {
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", folder);
    }
}

// Mostly the command registry (`generate_handler!`) + builder wiring - one long
// but flat list, not branching logic, so the line count is expected to grow with
// each new IPC command.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Launched by an agent's hook to record a session's model and effort: do that
    // and exit before anything of the app (a window, a lowered priority) starts.
    if agents::running_model::run_hook_sink_if_requested() {
        return;
    }

    #[cfg(windows)]
    {
        // Agents can launch CPU-heavy compilers and dev servers. Lower this
        // process before creating WebView2 or PTY children so the whole tree
        // yields scheduler time to games and other foreground applications.
        if let Err(error) = process_priority::lower_current_process() {
            eprintln!("could not lower PADE process priority: {error}");
        }
    }
    // Started as the PTY host (a build-named copy of this executable, run by
    // the app): serve the agents' terminals and exit, with no window at all.
    // After the priority drop above, so the host and every agent it starts
    // inherit it.
    if terminal::pty_host::run_if_requested() {
        return;
    }
    #[cfg(windows)]
    configure_webview2_environment();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .on_window_event(|window, event| {
            // WebView2 doesn't reliably fire the frontend's prefers-color-scheme
            // change for a window that stays focused; the native ThemeChanged does.
            match event {
                tauri::WindowEvent::ThemeChanged(theme) => {
                    platform::window::theme::on_theme_changed(window, *theme);
                }
                tauri::WindowEvent::Destroyed => {
                    workspace::ide::bridge::window_closed(window.app_handle(), window.label());
                    platform::window::on_destroyed(window);
                }
                _ => {}
            }
        })
        .setup(|app| {
            workspace::migrate_from_ade(); // one-time ade → pade data migration
            let handle = app.handle();
            workspace::init(handle);
            terminal::pty::init(handle);
            platform::window_handoff::init(handle);
            terminal::runner::init(handle);
            workspace::watcher::init(handle);
            agents::running_model::init(handle);
            agents::conversation_watch::init(handle);
            update::init(handle);
            pacing::init(handle);
            presence::init(handle);
            calendar::init(handle);
            workspace::ide::bridge::init(handle);
            app.manage(platform::window::WindowProjects::default());
            app.manage(platform::discord::DiscordState::default());
            app.manage(platform::system_load::CpuSampler::default());
            // Paint the main window in-theme before showing it, so a dark desktop
            // doesn't flash a white webview before the UI first renders. The window
            // is created hidden (see tauri.conf.json) and shown here once themed.
            if let Some(main) = app.get_webview_window(platform::window::MAIN_WINDOW_LABEL) {
                platform::window::theme::paint_surface(&main);
                let _ = main.show();
                // Crash recovery arms from the FRONTEND (`recovery_arm` with
                // its live location.href) - a backend capture here raced
                // navigation and rebuilt a crashed window onto about:blank.
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            agents::agents_detect,
            platform::clipboard::clipboard_image_save,
            platform::system_load::system_load,
            platform::contextmenu::context_menu_register,
            platform::contextmenu::context_menu_unregister,
            platform::contextmenu::context_menu_status,
            platform::design::design_tools,
            platform::design::design_open,
            platform::discord::discord_set_activity,
            platform::discord::discord_clear_activity,
            workspace::ide::editors::ide_detect,
            workspace::ide::editors::ide_add_editor,
            workspace::ide::editors::ide_remove_editor,
            workspace::ide::suggest::ide_suggest,
            workspace::ide::suggest::ide_choose_editor,
            workspace::ide::kinds::ide_kind_options,
            workspace::ide::kinds::ide_kinds,
            workspace::ide::kinds::ide_project_kinds,
            workspace::project_icon::project_icons,
            workspace::ide::languages::ide_project_languages,
            workspace::ide::bridge::ide_bridge_publish,
            workspace::ide::bridge::ide_bridge_withdraw,
            workspace::ide::bridge::ide_bridge_answer,
            workspace::ide::open::ide_open,
            workspace::ide::open::ide_open_file,
            workspace::members::members_list,
            platform::desktop::open_in_explorer,
            platform::desktop::reveal_in_explorer,
            platform::desktop::open_in_terminal,
            platform::desktop::open_url,
            platform::desktop::restart,
            platform::window::window_create,
            platform::window::window_register_project,
            platform::window::window_focus_project,
            platform::window::order::window_focus_relative,
            platform::window::order::window_list,
            platform::window::order::window_reorder,
            platform::window::order::window_focus_label,
            platform::window::theme::window_theme,
            platform::window_handoff::window_hand_off,
            platform::window_handoff::window_take_handoffs,
            terminal::pty::pty_spawn,
            terminal::pty::pty_write,
            terminal::pty::pty_resize,
            terminal::pty::pty_kill,
            terminal::pty::session_task_stop,
            terminal::pty::session_task_running,
            terminal::pty::pty_history,
            terminal::pty::pty_list,
            platform::recovery::recovery_arm,
            terminal::theming::agent_theme_publish,
            agents::resume::agent_resume_args,
            agents::conversations::agent_conversations,
            agents::storage::chat_storage,
            agents::storage::chat_storage_delete,
            agents::session_context::agent_session_context,
            agents::session_context::agent_session_goal,
            agents::token_burn::session_token_usage,
            agents::running_model::agent_running_model,
            agents::running_model::agent_model_options,
            agents::running_model::agent_apply_model,
            agents::running_model::pacing_control::agent_set_pacing_control,
            agents::running_model::pacing_control::hook_notes::agent_pacing_spawn_refused,
            agents::keybindings::claude_keybindings,
            agents::compaction::claude_auto_compact_window,
            terminal::runner::runner_start,
            terminal::runner::runner_stop,
            terminal::runner::runner_list,
            workspace::watcher::arm::watch_projects,
            workspace::watcher::feed::watch_status,
            workspace::watcher::directories::watch_dirs,
            workspace::watcher::languages::watch_languages,
            workspace::watcher::feed::feed_diff,
            workspace::watcher::feed::feed_image,
            workspace::watcher::feed::feed_text,
            workspace::watcher::feed::feed_video,
            workspace::watcher::feed::feed_ignored,
            vcs::status::vcs_status,
            vcs::log::vcs_log,
            vcs::status::vcs_diff,
            vcs::branches::vcs_branches,
            vcs::branches::vcs_branch_of,
            vcs::branches::vcs_remote_branches,
            vcs::branches::vcs_switch_branch,
            vcs::pull::vcs_pull,
            vcs::inspect::vcs_commit,
            vcs::inspect::vcs_commit_diff,
            vcs::inspect::vcs_commit_image,
            vcs::inspect::vcs_commit_video,
            vcs::inspect::vcs_commit_text,
            vcs::remote::vcs_default_branch,
            vcs::remote::vcs_remote_url,
            vcs::clone::vcs_git_installed,
            vcs::clone::vcs_has_ssh_key,
            vcs::clone::vcs_probe_remote,
            vcs::clone::vcs_clone,
            vcs::worktree::vcs_worktree_add,
            vcs::restore::vcs_restore_candidates,
            vcs::restore::vcs_restore_checkout,
            workspace::config::config_list,
            workspace::config::config_read,
            terminal::tasks::tasks_descriptors,
            terminal::tasks::tasks_list,
            terminal::schemes::terminal_schemes,
            usage::usage_get,
            usage::usage_account_agent,
            usage::limit_reset::limit_reset_offers,
            usage::limit_reset::limit_reset_claim,
            pacing::pacing_report,
            pacing::pacing_shadow_summary,
            presence::presence_reading,
            presence::presence_user_input,
            presence::presence_breaks,
            calendar::commands::calendar_status,
            calendar::commands::calendar_connect,
            calendar::commands::calendar_cancel_connect,
            calendar::commands::calendar_disconnect,
            calendar::commands::calendar_sync,
            agents::naming::project_autoname,
            agents::naming::session_generate_name,
            agents::naming::session_naming_pause,
            agents::summary::session_summarize,
            agents::user_prompts::session_user_prompts,
            workspace::launch::launch_context,
            workspace::store::settings_get,
            workspace::roots::workspace_add_root,
            workspace::roots::workspace_remove_root,
            workspace::roots::workspace_probe_path,
            workspace::roots::workspace_scan,
            workspace::recents::workspace_open,
            workspace::handoff_doc::handoff_doc_delete,
            workspace::temp::workspace_temp,
            workspace::relocate::workspace_move,
            workspace::save::workspace_rename,
            workspace::relocate::workspace_rename_folder,
            workspace::save::workspace_save_migrate,
            workspace::labels::workspace_set_label,
            workspace::delete::workspace_delete,
            workspace::delete::workspace_prune,
            workspace::roots::workspace_create,
            workspace::recents::workspace_clear_recent,
            workspace::recents::workspace_set_pinned,
            workspace::recents::workspace_remove_recent,
            workspace::recents::workspace_set_pinned_order,
            workspace::delete::workspace_delete_directory,
            workspace::preferences::set_default_agent,
            workspace::preferences::set_project_agent,
            workspace::preferences::set_prefs,
            update::update_status,
            update::update_check,
        ])
        .build(tauri::generate_context!())
        .unwrap_or_else(|error| {
            eprintln!("error while building ADE: {error}");
            std::process::exit(1)
        })
        .run(|handle, event| {
            // As the app exits, terminate every agent PTY so no child lingers
            // and the workspace cwd-lock is released - letting the user reopen
            // and pick up cleanly. Only a deliberate exit gets here: a killed
            // app (a dev rebuild, a crash) leaves its agents running in the
            // PTY host, and the next start re-attaches them. The frontend has already closed its sessions
            // gracefully by now (App intercepts the window close and waits for
            // each agent's idle prompt before killing); this is the backstop
            // for whatever a force-close or a crashed WebView leaves behind.
            if matches!(event, tauri::RunEvent::Exit) {
                workspace::ide::bridge::withdraw_all(handle);
                return;
            }
            let tauri::RunEvent::ExitRequested { api, code, .. } = &event else {
                return;
            };
            // The last window closing mid crash-recovery is not an exit:
            // its replacement (same label, same URL) is about to be built,
            // and killing the PTYs now would defeat the recovery. An
            // explicit exit (`code` present) is always honored.
            let is_exit_for_recreation =
                code.is_none() && platform::recovery::is_recreate_pending();
            if is_exit_for_recreation {
                api.prevent_exit();
                return;
            }
            if let Some(host) = handle.try_state::<terminal::pty_host::client::HostClient>() {
                terminal::pty::kill_all(host.inner());
            }
        });
}
