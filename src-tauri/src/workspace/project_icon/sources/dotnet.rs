//! C# and .NET: the project file's icons and the MSIX manifest's logos.

use crate::workspace::project_icon::files::{RelativePath, Unit};
use crate::workspace::project_icon::markup::{elements, Element};
use crate::workspace::project_icon::sources::Candidates;

const PROJECT_EXTENSIONS: &[&str] = &["csproj", "fsproj", "vbproj"];
const SHARED_PROPERTIES: &str = "Directory.Build.props";
const APPX_MANIFEST_NAMES: &[&str] = &["package.appxmanifest", "appxmanifest.xml"];
const SEARCH_DEPTH: usize = 3;
const MAXIMUM_PROJECTS: usize = 8;
/// Properties that stand for the project file's own folder.
const OWN_FOLDER_PROPERTIES: &[&str] = &[
    "$(MSBuildThisFileDirectory)",
    "$(MSBuildProjectDirectory)",
    "$(ProjectDir)",
];
const UNRESOLVED_PROPERTY: &str = "$(";
const LOGO_ATTRIBUTES: &[&str] = &[
    "Square44x44Logo",
    "uap:Square44x44Logo",
    "Square150x150Logo",
    "uap:Square150x150Logo",
];
const LOGO_ELEMENT: &str = "Logo";
const HIGH_CONTRAST_QUALIFIER: &str = "contrast-";
const TEST_PROJECT_WORD: &str = "test";

/// A path as an `MSBuild` file writes it, relative to that file's `folder`.
fn msbuild_path(folder: &RelativePath, written: &str) -> Option<RelativePath> {
    let mut written = written.to_string();
    for property in OWN_FOLDER_PROPERTIES {
        written = written.replace(property, "./");
    }
    // `./\file` after the substitution would read as a doubled separator.
    let written = written.replace('\\', "/").replace(".//", "./");
    if written.contains(UNRESOLVED_PROPERTY) {
        return None;
    }
    folder.join(&written)
}

/// One project or properties file's elements and folder.
struct BuildFile {
    folder: RelativePath,
    elements: Vec<Element>,
}

impl BuildFile {
    fn read(unit: &Unit<'_>, path: &RelativePath) -> Option<Self> {
        Some(Self {
            folder: path.parent(),
            elements: elements(&unit.project.text(path)?),
        })
    }

    fn values<'file>(&'file self, name: &'file str) -> impl Iterator<Item = &'file str> {
        self.elements
            .iter()
            .filter(move |element| element.is_named(name))
            .map(|element| element.text.as_str())
    }

    /// An application before a library: it is what the user runs.
    fn rank(&self) -> usize {
        match self.values("OutputType").next() {
            Some("WinExe") => 0,
            Some("Exe") => 1,
            _ => 2,
        }
    }

    fn application_icons(&self) -> Vec<RelativePath> {
        let maui = self
            .elements
            .iter()
            .filter(|element| element.is_named("MauiIcon"))
            .filter_map(|element| element.attribute("Include"));
        self.values("ApplicationIcon")
            .chain(maui)
            .filter_map(|written| msbuild_path(&self.folder, written))
            .collect()
    }

    /// `PackageIcon` names the file inside the package, so the file itself is
    /// beside the project or wherever an item packs it from.
    fn package_icons(&self) -> Vec<RelativePath> {
        self.values("PackageIcon")
            .flat_map(|name| {
                let packed = self
                    .elements
                    .iter()
                    .filter_map(|element| element.attribute("Include"))
                    .filter(move |include| include.ends_with(name));
                std::iter::once(name).chain(packed)
            })
            .filter_map(|written| msbuild_path(&self.folder, written))
            .collect()
    }
}

/// Every scale and target-size variant of a logo the manifest names.
fn logo_variants(unit: &Unit<'_>, folder: &RelativePath, written: &str) -> Vec<RelativePath> {
    let Some(logo) = folder.join(written) else {
        return Vec::new();
    };
    let Some((stem, extension)) = logo.name().rsplit_once('.') else {
        return Vec::new();
    };
    let prefix = format!("{stem}.").to_ascii_lowercase();
    let extension = extension.to_ascii_lowercase();
    unit.project
        .entries(&logo.parent())
        .into_iter()
        .filter(|entry| {
            let name = entry.name().to_ascii_lowercase();
            name.starts_with(&prefix)
                && entry.extension() == extension
                && !name.contains(HIGH_CONTRAST_QUALIFIER)
        })
        .collect()
}

fn manifest_logos(unit: &Unit<'_>) -> Vec<RelativePath> {
    let manifests = unit.find(SEARCH_DEPTH, |path| {
        let name = path.name().to_ascii_lowercase();
        APPX_MANIFEST_NAMES.contains(&name.as_str())
    });
    let Some(manifest) = manifests.first() else {
        return Vec::new();
    };
    let Some(text) = unit.project.text(manifest) else {
        return Vec::new();
    };
    let folder = manifest.parent();
    let elements = elements(&text);
    let attributes = elements.iter().flat_map(|element| {
        LOGO_ATTRIBUTES
            .iter()
            .filter_map(|name| element.attribute(name))
    });
    let named = elements
        .iter()
        .filter(|element| element.is_named(LOGO_ELEMENT))
        .map(|element| element.text.as_str());
    attributes
        .chain(named)
        .flat_map(|written| logo_variants(unit, &folder, written))
        .collect()
}

pub(super) fn dotnet(unit: &Unit<'_>) -> Candidates {
    let mut projects: Vec<BuildFile> = unit
        .find(SEARCH_DEPTH, |path| {
            PROJECT_EXTENSIONS.contains(&path.extension().as_str())
                && !path.name().to_ascii_lowercase().contains(TEST_PROJECT_WORD)
        })
        .iter()
        .take(MAXIMUM_PROJECTS)
        .filter_map(|path| BuildFile::read(unit, path))
        .collect();
    projects.sort_by_key(BuildFile::rank);
    projects.extend(
        unit.file(SHARED_PROPERTIES)
            .and_then(|path| BuildFile::read(unit, &path)),
    );

    let application = projects.iter().map(BuildFile::application_icons);
    let logos = std::iter::once_with(|| manifest_logos(unit));
    let package = projects.iter().map(BuildFile::package_icons);
    application.chain(logos).chain(package).collect()
}
