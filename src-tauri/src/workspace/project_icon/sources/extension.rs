//! Extensions: WXT, plain browser extensions, VS Code and `IntelliJ` plugins.

use crate::util::lenient::{known_or_none, Lenient, LenientMap};
use crate::workspace::project_icon::files::{RelativePath, Unit};
use crate::workspace::project_icon::markup::{line_values, quoted_strings};
use crate::workspace::project_icon::sources::{first_existing, inside, json, Candidates};
use serde::de::IgnoredAny;
use serde::Deserialize;
use std::collections::BTreeMap;

const WXT_CONFIGS: &[&str] = &[
    "wxt.config.ts",
    "wxt.config.js",
    "wxt.config.mts",
    "wxt.config.mjs",
];
const WXT_ICON_FOLDERS: &[&str] = &["public/icon", "public/icons", "public"];
/// What the auto-icons module draws every size from.
const WXT_SOURCE_ICONS: &[&str] = &["assets/icon.svg", "assets/icon.png"];
const MANIFEST_FOLDERS: &[&str] = &["", "src", "public", "extension", "static"];
const MANIFEST_NAME: &str = "manifest.json";
const PLUGIN_ICON: &str = "META-INF/pluginIcon.svg";
const PLUGIN_ICON_DEPTH: usize = 5;
const GRADLE_FILES: &[&str] = &["build.gradle.kts", "build.gradle", "settings.gradle.kts"];
const ICON_WORDS: &[&str] = &["icon", "logo"];

/// Whether a file in an extension's public folder is named like its icon: a
/// size (`48`, `128x128`), or `icon`/`logo` with an optional size.
fn is_icon_name(path: &RelativePath) -> bool {
    let stem = path.name().split('.').next().unwrap_or_default();
    let stem = stem.to_ascii_lowercase();
    let size = ICON_WORDS
        .iter()
        .find_map(|word| stem.strip_prefix(word))
        .unwrap_or(&stem);
    size.chars()
        .all(|character| character.is_ascii_digit() || matches!(character, '-' | '_' | 'x' | '@'))
}

pub(super) fn wxt(unit: &Unit<'_>) -> Candidates {
    let Some(config) = WXT_CONFIGS.iter().find_map(|name| unit.text(name)) else {
        return Vec::new();
    };
    let source = line_values(&config, "srcDir").first().copied();
    let bases: Vec<&str> = ["", "src"].into_iter().chain(source).collect();
    let public = bases.iter().flat_map(|base| {
        WXT_ICON_FOLDERS
            .iter()
            .filter_map(|folder| unit.path(&inside(base, folder)))
            .flat_map(|folder| unit.project.entries(&folder))
            .filter(is_icon_name)
    });
    let written = quoted_strings(&config).into_iter().filter(|string| {
        let lowercase = string.to_ascii_lowercase();
        ICON_WORDS.iter().any(|word| lowercase.contains(word))
    });
    let declared = written.filter_map(|string| {
        let string = string.trim_start_matches('/');
        first_existing(unit, &["public", "src/public", "", "src"], string)
    });
    let drawn_from = bases.iter().flat_map(|base| {
        WXT_SOURCE_ICONS
            .iter()
            .filter_map(|icon| unit.file(&inside(base, icon)))
    });
    vec![public.chain(declared).chain(drawn_from).collect()]
}

/// A browser action's `default_icon`: one file, or one per size.
#[derive(Deserialize)]
#[serde(untagged)]
enum DefaultIcon {
    One(String),
    Sized(BTreeMap<String, String>),
}

#[derive(Deserialize)]
struct Action {
    default_icon: Option<DefaultIcon>,
}

#[derive(Deserialize)]
struct ExtensionManifest {
    /// Only an extension's manifest has it; a web app manifest doesn't.
    #[serde(rename = "manifest_version")]
    _version: IgnoredAny,
    icons: Option<LenientMap<String>>,
    #[serde(default, deserialize_with = "known_or_none")]
    action: Option<Action>,
    #[serde(default, deserialize_with = "known_or_none")]
    browser_action: Option<Action>,
}

impl ExtensionManifest {
    fn written_icons(self) -> Vec<String> {
        let listed = self.icons.and_then(Lenient::known).unwrap_or_default();
        let actions = [self.action, self.browser_action]
            .into_iter()
            .flatten()
            .filter_map(|action| action.default_icon)
            .flat_map(|icon| match icon {
                DefaultIcon::One(one) => vec![one],
                DefaultIcon::Sized(sized) => sized.into_values().collect(),
            });
        listed.into_values().chain(actions).collect()
    }
}

pub(super) fn browser_extension(unit: &Unit<'_>) -> Candidates {
    MANIFEST_FOLDERS
        .iter()
        .filter_map(|folder| {
            let manifest: ExtensionManifest = json(unit, &inside(folder, MANIFEST_NAME))?;
            let candidates = manifest
                .written_icons()
                .iter()
                .filter_map(|icon| {
                    let icon = icon.trim_start_matches('/');
                    first_existing(unit, &[folder, "public", ""], icon)
                })
                .collect();
            Some(candidates)
        })
        .collect()
}

#[derive(Deserialize)]
struct Engines {
    #[serde(rename = "vscode")]
    _vscode: IgnoredAny,
}

#[derive(Deserialize)]
struct VsCodeManifest {
    #[serde(rename = "engines")]
    _engines: Engines,
    icon: String,
}

pub(super) fn vscode_extension(unit: &Unit<'_>) -> Candidates {
    let manifest: Option<VsCodeManifest> = json(unit, "package.json");
    manifest
        .and_then(|manifest| unit.file(&manifest.icon))
        .into_iter()
        .map(|icon| vec![icon])
        .collect()
}

pub(super) fn intellij_plugin(unit: &Unit<'_>) -> Candidates {
    let conventional = ["src/main/resources", "resources", ""];
    if let Some(icon) = first_existing(unit, &conventional, PLUGIN_ICON) {
        return vec![vec![icon]];
    }
    let is_gradle = GRADLE_FILES.iter().any(|name| unit.file(name).is_some());
    if !is_gradle {
        return Vec::new();
    }
    vec![unit.find(PLUGIN_ICON_DEPTH, |path| {
        path.as_str().ends_with(PLUGIN_ICON)
    })]
}
