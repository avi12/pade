//! Which folder's declaration speaks for a project: the root, else the main
//! app of its workspace.

use crate::workspace::members::MANIFESTS;
use crate::workspace::project_icon::files::{Project, RelativePath, Unit};
use crate::workspace::project_icon::image::best_picture;
use crate::workspace::project_icon::sources::DETECTORS;
use crate::workspace::project_icon::ProjectIcon;
use std::path::Path;

/// Folder names a workspace gives its main app, the likeliest first.
const APP_NAMES: &[&str] = &[
    "app",
    "desktop",
    "web",
    "extension",
    "client",
    "frontend",
    "site",
    "website",
    "www",
    "ui",
    "mobile",
];
/// The folder whose every child is an app.
const APPS_FOLDER: &str = "apps";
/// Manifests that mark a member besides the ones the member census reads.
const FURTHER_MANIFESTS: &[&str] = &["pubspec.yaml", "manifest.json"];
const DOTNET_PROJECT_EXTENSION: &str = "csproj";
/// Files that make a member an app wherever it sits and whatever it is called.
const APP_SHELL_FILES: &[&str] = &[
    "wxt.config.ts",
    "wxt.config.js",
    "src-tauri/tauri.conf.json",
];
/// How many folders may sit above a member's manifest.
const MEMBER_DEPTH: usize = 2;
/// How many members are tried before giving up.
const MAXIMUM_MEMBERS: usize = 4;

/// The project's own icon at `pixels`, if it declares a readable one.
pub(super) fn resolve_icon(root: &Path, pixels: u32) -> Option<ProjectIcon> {
    let project = Project::new(root);
    unit_icon(&project, RelativePath::default(), pixels)
        .or_else(|| {
            main_members(&project)
                .into_iter()
                .find_map(|member| unit_icon(&project, member, pixels))
        })
        .map(|data_url| ProjectIcon { data_url })
}

fn unit_icon(project: &Project, directory: RelativePath, pixels: u32) -> Option<String> {
    let unit = Unit { project, directory };
    DETECTORS
        .iter()
        .flat_map(|detector| detector(&unit))
        .find_map(|candidates| best_picture(project, &candidates, pixels))
}

fn is_manifest(path: &RelativePath) -> bool {
    let name = path.name();
    MANIFESTS.iter().any(|(manifest, _)| *manifest == name)
        || FURTHER_MANIFESTS.contains(&name)
        || path.extension() == DOTNET_PROJECT_EXTENSION
}

/// The members that look like the workspace's main app, likeliest first. A
/// workspace's only member counts whatever it is called.
fn main_members(project: &Project) -> Vec<RelativePath> {
    let root = RelativePath::default();
    let mut members: Vec<RelativePath> = project
        .files()
        .iter()
        .filter(|path| {
            path.depth_below(&root)
                .is_some_and(|depth| (1..=MEMBER_DEPTH).contains(&depth))
                && is_manifest(path)
        })
        .map(RelativePath::parent)
        .collect();
    members.sort_by(|left, right| left.as_str().cmp(right.as_str()));
    members.dedup();

    let is_only_member = members.len() == 1;
    let rank = |member: &RelativePath| {
        let name = member.name();
        let is_namesake = project
            .name()
            .is_some_and(|root| root.eq_ignore_ascii_case(name));
        if is_namesake {
            return Some(0);
        }
        if let Some(position) = APP_NAMES.iter().position(|app| *app == name) {
            return Some(position + 1);
        }
        let is_app = member.parent().name() == APPS_FOLDER;
        let is_conventional = is_app || is_only_member;
        if is_conventional {
            return Some(APP_NAMES.len() + 1);
        }
        let is_app_shell = APP_SHELL_FILES
            .iter()
            .any(|file| member.join(file).is_some_and(|path| project.is_file(&path)));
        is_app_shell.then_some(APP_NAMES.len() + 2)
    };
    let mut ranked: Vec<(usize, RelativePath)> = members
        .iter()
        .filter_map(|member| Some((rank(member)?, member.clone())))
        .collect();
    ranked.sort_by_key(|(rank, _)| *rank);
    ranked
        .into_iter()
        .take(MAXIMUM_MEMBERS)
        .map(|(_, member)| member)
        .collect()
}
