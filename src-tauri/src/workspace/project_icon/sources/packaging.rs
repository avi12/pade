//! Packaging metadata of native projects: Cargo bundlers, Python's Briefcase
//! and `PyInstaller`, and Windows resource scripts.

use crate::workspace::project_icon::files::{RelativePath, Unit};
use crate::workspace::project_icon::markup::{line_values, quoted_strings};
use crate::workspace::project_icon::sources::Candidates;
use toml::{Table, Value};

const CARGO_MANIFEST: &str = "Cargo.toml";
/// The `package.metadata` tables Rust bundlers read.
const CARGO_BUNDLERS: &[&str] = &["bundle", "packager", "winres", "winresource"];
const CARGO_ICON_KEYS: &[&str] = &["icon", "icons", "OriginalIcon"];
const PYTHON_MANIFEST: &str = "pyproject.toml";
/// What Briefcase appends to the stem it is given.
const BRIEFCASE_SUFFIXES: &[&str] = &[
    ".svg", ".png", ".ico", "-16.png", "-32.png", "-64.png", "-128.png", "-256.png",
];
const SPEC_EXTENSION: &str = "spec";
const RESOURCE_EXTENSION: &str = "rc";
const RESOURCE_ICON_KEYWORD: &str = "ICON";
const RESOURCE_DEPTH: usize = 2;

/// A string, or each string of a list.
fn strings(value: &Value) -> Vec<&str> {
    match value {
        Value::String(one) => vec![one],
        Value::Array(many) => many.iter().filter_map(Value::as_str).collect(),
        _ => Vec::new(),
    }
}

fn table<'table>(from: &'table Table, key: &str) -> Option<&'table Table> {
    from.get(key)?.as_table()
}

fn manifest(unit: &Unit<'_>, name: &str) -> Option<Table> {
    unit.text(name)?.parse().ok()
}

pub(super) fn rust(unit: &Unit<'_>) -> Candidates {
    let Some(cargo) = manifest(unit, CARGO_MANIFEST) else {
        return Vec::new();
    };
    let Some(metadata) = table(&cargo, "package").and_then(|package| table(package, "metadata"))
    else {
        return Vec::new();
    };
    let declared = CARGO_BUNDLERS
        .iter()
        .filter_map(|bundler| table(metadata, bundler))
        .flat_map(|bundler| {
            CARGO_ICON_KEYS
                .iter()
                .filter_map(|key| bundler.get(*key))
                .flat_map(strings)
        })
        .filter_map(|written| unit.file(written))
        .collect();
    vec![declared]
}

fn briefcase_icons(unit: &Unit<'_>) -> Vec<RelativePath> {
    let Some(project) = manifest(unit, PYTHON_MANIFEST) else {
        return Vec::new();
    };
    let Some(briefcase) = table(&project, "tool").and_then(|tool| table(tool, "briefcase")) else {
        return Vec::new();
    };
    let apps = table(briefcase, "app")
        .into_iter()
        .flat_map(Table::values)
        .filter_map(Value::as_table);
    apps.chain(std::iter::once(briefcase))
        .filter_map(|section| section.get("icon")?.as_str())
        .flat_map(|stem| {
            BRIEFCASE_SUFFIXES
                .iter()
                .filter_map(move |suffix| unit.file(&format!("{stem}{suffix}")))
        })
        .collect()
}

pub(super) fn python(unit: &Unit<'_>) -> Candidates {
    let specifications = unit.find(0, |path| path.extension() == SPEC_EXTENSION);
    let frozen = specifications
        .iter()
        .filter_map(|path| unit.project.text(path))
        .flat_map(|text| {
            line_values(&text, "icon")
                .into_iter()
                .filter_map(|written| unit.file(written))
                .collect::<Vec<_>>()
        })
        .collect();
    vec![briefcase_icons(unit), frozen]
}

/// The `ICON` statements of a Windows resource script.
pub(super) fn windows_resources(unit: &Unit<'_>) -> Candidates {
    unit.find(RESOURCE_DEPTH, |path| {
        path.extension() == RESOURCE_EXTENSION
    })
    .iter()
    .filter_map(|script| {
        let text = unit.project.text(script)?;
        let folder = script.parent();
        Some(
            text.lines()
                .filter(|line| line.split_whitespace().nth(1) == Some(RESOURCE_ICON_KEYWORD))
                .flat_map(quoted_strings)
                .filter_map(|written| folder.join(&written.replace("\\\\", "/")))
                .collect(),
        )
    })
    .collect()
}
