//! Mobile apps: Flutter, Android launcher icons and Apple asset catalogs.

use crate::util::lenient::known_items;
use crate::workspace::project_icon::files::{RelativePath, Unit};
use crate::workspace::project_icon::markup::{elements, line_values};
use crate::workspace::project_icon::sources::Candidates;
use serde::Deserialize;

const PUBSPEC: &str = "pubspec.yaml";
const FLUTTER_ICON_SECTIONS: &[&str] = &["flutter_launcher_icons", "flutter_icons"];
const FLUTTER_ICON_KEYS: &[&str] = &["image_path", "image_path_android", "image_path_ios"];
const ANDROID_MANIFESTS: &[&str] = &[
    "app/src/main/AndroidManifest.xml",
    "src/main/AndroidManifest.xml",
    "android/app/src/main/AndroidManifest.xml",
    "composeApp/src/androidMain/AndroidManifest.xml",
    "AndroidManifest.xml",
];
const ANDROID_RESOURCES: &str = "res";
const ANDROID_PICTURES: &[&str] = &["png", "webp"];
const ASSET_CATALOG_DEPTH: usize = 5;
const ASSET_CONTENTS: &str = "Contents.json";
const APP_ICON_SET_PREFIX: &str = "AppIcon";
const APP_ICON_SET_EXTENSION: &str = "appiconset";
const APPLE_MARKER_EXTENSIONS: &[&str] = &["xcodeproj", "xcworkspace", "xcassets"];
const APPLE_MARKER_NAMES: &[&str] = &["ios", "macos", "Package.swift"];

pub(super) fn flutter(unit: &Unit<'_>) -> Candidates {
    let Some(pubspec) = unit.text(PUBSPEC) else {
        return Vec::new();
    };
    let is_declaring = FLUTTER_ICON_SECTIONS
        .iter()
        .any(|section| pubspec.contains(section));
    if !is_declaring {
        return Vec::new();
    }
    let declared = FLUTTER_ICON_KEYS
        .iter()
        .flat_map(|key| line_values(&pubspec, key))
        .filter_map(|written| unit.file(written))
        .collect();
    vec![declared]
}

/// The pictures of a resource reference such as `@mipmap/ic_launcher`, across
/// the density folders.
fn resource_pictures(unit: &Unit<'_>, manifest: &RelativePath, written: &str) -> Vec<RelativePath> {
    let Some((kind, name)) = written
        .strip_prefix('@')
        .and_then(|reference| reference.split_once('/'))
    else {
        return Vec::new();
    };
    let Some(resources) = manifest.parent().join(ANDROID_RESOURCES) else {
        return Vec::new();
    };
    unit.project
        .entries(&resources)
        .into_iter()
        .filter(|folder| folder.name().split('-').next() == Some(kind))
        .flat_map(|folder| {
            ANDROID_PICTURES
                .iter()
                .filter_map(move |extension| folder.join(&format!("{name}.{extension}")))
        })
        .filter(|picture| unit.project.is_file(picture))
        .collect()
}

pub(super) fn android(unit: &Unit<'_>) -> Candidates {
    ANDROID_MANIFESTS
        .iter()
        .filter_map(|written| {
            let manifest = unit.file(written)?;
            let elements = elements(&unit.project.text(&manifest)?);
            let icon = elements
                .iter()
                .find(|element| element.is_named("application"))?
                .attribute("android:icon")?;
            Some(resource_pictures(unit, &manifest, icon))
        })
        .collect()
}

#[derive(Deserialize)]
struct AssetImage {
    filename: Option<String>,
}

#[derive(Deserialize)]
struct AssetContents {
    #[serde(default, deserialize_with = "known_items")]
    images: Vec<AssetImage>,
}

fn is_app_icon_set(path: &RelativePath) -> bool {
    let set = path.parent();
    path.name() == ASSET_CONTENTS
        && set.name().starts_with(APP_ICON_SET_PREFIX)
        && set.extension() == APP_ICON_SET_EXTENSION
}

pub(super) fn apple(unit: &Unit<'_>) -> Candidates {
    let is_apple = unit.project.entries(&unit.directory).iter().any(|entry| {
        APPLE_MARKER_EXTENSIONS.contains(&entry.extension().as_str())
            || APPLE_MARKER_NAMES.contains(&entry.name())
    });
    if !is_apple {
        return Vec::new();
    }
    unit.find(ASSET_CATALOG_DEPTH, is_app_icon_set)
        .iter()
        .filter_map(|path| {
            let contents: AssetContents = serde_json::from_str(&unit.project.text(path)?).ok()?;
            let set = path.parent();
            Some(
                contents
                    .images
                    .iter()
                    .filter_map(|image| set.join(image.filename.as_deref()?))
                    .collect(),
            )
        })
        .collect()
}
