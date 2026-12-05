//! Desktop app shells: Tauri, Electron and Wails.

use crate::util::lenient::known_or_none;
use crate::workspace::project_icon::files::{RelativePath, Unit};
use crate::workspace::project_icon::markup::line_values;
use crate::workspace::project_icon::sources::{first_existing, inside, json, Candidates};
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;

const TAURI_CONFIGS: &[&str] = &["src-tauri/tauri.conf.json", "tauri.conf.json"];
const ELECTRON_BUILDER_CONFIGS: &[&str] = &[
    "electron-builder.yml",
    "electron-builder.yaml",
    "electron-builder.json",
];
const ELECTRON_PACKAGES: &[&str] = &["electron", "electron-builder"];
const DEFAULT_BUILD_RESOURCES: &str = "build";
const BUILD_RESOURCE_ICONS: &[&str] = &["icon.svg", "icon.png", "icon.ico"];
/// What an icon written without an extension may be.
const IMPLIED_EXTENSIONS: &[&str] = &["", ".png", ".ico"];
const WAILS_CONFIG: &str = "wails.json";
const WAILS_ICON: &str = "build/appicon.png";

#[derive(Deserialize)]
struct TauriBundle {
    #[serde(default)]
    icon: Vec<String>,
}

#[derive(Deserialize)]
struct TauriSection {
    bundle: Option<TauriBundle>,
}

/// Version 2 puts `bundle` at the top, version 1 under `tauri`.
#[derive(Deserialize)]
struct TauriConfig {
    bundle: Option<TauriBundle>,
    tauri: Option<TauriSection>,
}

pub(super) fn tauri(unit: &Unit<'_>) -> Candidates {
    TAURI_CONFIGS
        .iter()
        .filter_map(|written| {
            let config: TauriConfig = json(unit, written)?;
            let folder = unit.path(written)?.parent();
            let bundle = config
                .bundle
                .or_else(|| config.tauri.and_then(|section| section.bundle))?;
            Some(
                bundle
                    .icon
                    .iter()
                    .filter_map(|icon| folder.join(icon))
                    .collect(),
            )
        })
        .collect()
}

#[derive(Deserialize)]
struct Directories {
    #[serde(rename = "buildResources")]
    build_resources: Option<String>,
}

#[derive(Deserialize)]
struct Platform {
    #[serde(default, deserialize_with = "known_or_none")]
    icon: Option<String>,
}

#[derive(Deserialize, Default)]
struct BuilderConfig {
    #[serde(default, deserialize_with = "known_or_none")]
    icon: Option<String>,
    directories: Option<Directories>,
    win: Option<Platform>,
    linux: Option<Platform>,
    mac: Option<Platform>,
}

#[derive(Deserialize)]
struct ElectronPackage {
    #[serde(default, deserialize_with = "known_or_none")]
    build: Option<BuilderConfig>,
    #[serde(default)]
    dependencies: BTreeMap<String, Value>,
    #[serde(default, rename = "devDependencies")]
    development_dependencies: BTreeMap<String, Value>,
}

impl ElectronPackage {
    fn depends_on_electron(&self) -> bool {
        ELECTRON_PACKAGES.iter().any(|name| {
            self.dependencies.contains_key(*name)
                || self.development_dependencies.contains_key(*name)
        })
    }
}

/// The icons an Electron app declares and its build-resources folder.
struct ElectronDeclaration {
    icons: Vec<String>,
    build_resources: String,
}

fn electron_declaration(unit: &Unit<'_>) -> Option<ElectronDeclaration> {
    let package: Option<ElectronPackage> = json(unit, "package.json");
    let builder = ELECTRON_BUILDER_CONFIGS
        .iter()
        .find_map(|name| unit.text(name));
    let is_electron = builder.is_some()
        || package
            .as_ref()
            .is_some_and(ElectronPackage::depends_on_electron);
    if !is_electron {
        return None;
    }

    let build = package
        .and_then(|package| package.build)
        .unwrap_or_default();
    let builder = builder.unwrap_or_default();
    let platforms = [build.win, build.linux, build.mac]
        .into_iter()
        .flatten()
        .filter_map(|platform| platform.icon);
    let icons = build
        .icon
        .into_iter()
        .chain(platforms)
        .chain(
            line_values(&builder, "icon")
                .into_iter()
                .map(str::to_string),
        )
        .collect();
    let build_resources = build
        .directories
        .and_then(|directories| directories.build_resources)
        .or_else(|| {
            let written = line_values(&builder, "buildResources");
            written.first().map(ToString::to_string)
        })
        .unwrap_or_else(|| DEFAULT_BUILD_RESOURCES.to_string());
    Some(ElectronDeclaration {
        icons,
        build_resources,
    })
}

pub(super) fn electron(unit: &Unit<'_>) -> Candidates {
    let Some(declaration) = electron_declaration(unit) else {
        return Vec::new();
    };
    let resources = declaration.build_resources.as_str();
    let declared: Vec<RelativePath> = declaration
        .icons
        .iter()
        .flat_map(|icon| {
            IMPLIED_EXTENSIONS.iter().filter_map(move |extension| {
                first_existing(unit, &["", resources], &format!("{icon}{extension}"))
            })
        })
        .collect();
    let conventional = BUILD_RESOURCE_ICONS
        .iter()
        .filter_map(|icon| unit.file(&inside(resources, icon)))
        .collect();
    vec![declared, conventional]
}

pub(super) fn wails(unit: &Unit<'_>) -> Candidates {
    if unit.file(WAILS_CONFIG).is_none() {
        return Vec::new();
    }
    unit.file(WAILS_ICON)
        .into_iter()
        .map(|icon| vec![icon])
        .collect()
}
