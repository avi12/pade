//! Per-project and default agent, user-added editors and the free-form preference patch.

use crate::util::off_worker;
use crate::util::validated::PathText;
use crate::workspace::arguments::AgentId;
use crate::workspace::roots::canonical_path;
use crate::workspace::store::update_settings;
use crate::workspace::store::AddedEditor;
use crate::workspace::store::Prefs;
use crate::workspace::store::Settings;

/// Master switch: set the default agent for every project and clear per-project
/// overrides so the whole workspace moves to it at once.
#[tauri::command]
pub(crate) async fn set_default_agent(agent: AgentId) -> Result<Settings, String> {
    off_worker(move || {
        update_settings(|settings| {
            settings.default_agent = Some(agent.into());
            settings.project_agents.clear();
            Ok(())
        })
    })
    .await
}

/// Override the agent for a single project.
#[tauri::command]
pub(crate) async fn set_project_agent(path: PathText, agent: AgentId) -> Result<Settings, String> {
    off_worker(move || {
        update_settings(|settings| {
            settings.project_agents.insert(path.into(), agent.into());
            Ok(())
        })
    })
    .await
}

/// Persist a user-added editor, de-duplicated by executable path (re-adding the
/// same path is a no-op move-to-end). Returns the refreshed settings.
pub(crate) fn add_editor(editor: AddedEditor) -> Result<Settings, String> {
    update_settings(|settings| {
        settings
            .prefs
            .added_editors
            .retain(|existing| existing.path != editor.path);
        settings.prefs.added_editors.push(editor);
        Ok(())
    })
}

/// Persist the user's explicit editor pick for one project - keyed by the
/// canonical path so spelling variants of the same folder resolve to one entry.
/// Returns the refreshed settings.
pub(crate) fn set_project_editor(path: &str, editor_id: &str) -> Result<Settings, String> {
    update_settings(|settings| {
        settings
            .prefs
            .ide_project_choices
            .insert(canonical_path(path), editor_id.to_string());
        Ok(())
    })
}

/// Drop a user-added editor by its id. Returns the refreshed settings; removing
/// an id that isn't present is a no-op.
pub(crate) fn remove_editor(id: &str) -> Result<Settings, String> {
    update_settings(|settings| {
        settings
            .prefs
            .added_editors
            .retain(|editor| editor.id != id);
        Ok(())
    })
}

pub(super) fn apply_prefs_patch(
    current: &mut Prefs,
    patch: serde_json::Map<String, serde_json::Value>,
) -> Result<(), String> {
    let serde_json::Value::Object(mut prefs) =
        serde_json::to_value(&*current).map_err(|error| error.to_string())?
    else {
        return Err("preferences did not serialize as an object".into());
    };
    for (key, value) in patch {
        if value.is_null() {
            prefs.remove(&key);
        } else {
            prefs.insert(key, value);
        }
    }
    *current = serde_json::from_value(serde_json::Value::Object(prefs))
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Apply only the preference fields the frontend changed. A null value removes
/// the optional key so its default takes effect again.
#[tauri::command]
pub(crate) async fn set_prefs(
    patch: serde_json::Map<String, serde_json::Value>,
) -> Result<Settings, String> {
    off_worker(move || update_settings(|settings| apply_prefs_patch(&mut settings.prefs, patch)))
        .await
}
