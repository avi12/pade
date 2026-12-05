//! Websites of any framework: the favicon the entry page links, the
//! conventional static files, then the web app manifest.

use crate::util::lenient::known_items;
use crate::workspace::project_icon::files::{RelativePath, Unit};
use crate::workspace::project_icon::markup::{elements, Element};
use crate::workspace::project_icon::sources::{first_existing, inside, json, Candidates};
use serde::Deserialize;

const ENTRY_PAGES: &[&str] = &[
    "index.html",
    "src/index.html",
    "public/index.html",
    "src/app.html",
    "app.html",
    "web/index.html",
    "app/views/layouts/application.html.erb",
];
/// Folders a server publishes at the site root.
const SERVED_FOLDERS: &[&str] = &["public", "static", "wwwroot", ""];
/// Stand-ins a framework template puts for the site root.
const ROOT_PLACEHOLDERS: &[&str] = &["%sveltekit.assets%", "%PUBLIC_URL%", "%BASE_URL%"];
const CONVENTIONAL_FAVICONS: &[&str] = &[
    "app/icon",
    "src/app/icon",
    "app/favicon",
    "src/app/favicon",
    "public/favicon",
    "static/favicon",
    "wwwroot/favicon",
    "src/favicon",
    "src/lib/assets/favicon",
    "app/assets/images/favicon",
    "web/favicon",
    "favicon",
    "public/icon",
    "static/icon",
];
const FAVICON_EXTENSIONS: &[&str] = &["svg", "png", "ico"];
const WEB_MANIFESTS: &[&str] = &["manifest.webmanifest", "site.webmanifest", "manifest.json"];
const ICON_RELATION: &str = "icon";
const TOUCH_ICON_RELATION: &str = "apple-touch-icon";

/// A page's reference to a file of its own site, or `None` for a remote, inline
/// or templated one.
fn linked_file(unit: &Unit<'_>, page_folder: &str, written: &str) -> Option<RelativePath> {
    let mut written = written.split(['?', '#']).next().unwrap_or_default();
    let mut is_from_root = written.starts_with('/');
    for placeholder in ROOT_PLACEHOLDERS {
        if let Some(rest) = written.strip_prefix(placeholder) {
            written = rest;
            is_from_root = true;
        }
    }
    let is_elsewhere = written.starts_with("//") || written.contains(['{', '<', ':']);
    if is_elsewhere {
        return None;
    }
    let written = written.trim_start_matches('/');
    let served = SERVED_FOLDERS.iter().copied();
    let bases: Vec<&str> = if is_from_root {
        served.chain([page_folder]).collect()
    } else {
        std::iter::once(page_folder).chain(served).collect()
    };
    first_existing(unit, &bases, written)
}

fn has_relation(link: &Element, relation: &str) -> bool {
    link.is_named("link")
        && link.attribute("rel").is_some_and(|relations| {
            relations
                .split_whitespace()
                .any(|one| one.eq_ignore_ascii_case(relation))
        })
}

fn linked_icons(unit: &Unit<'_>) -> Candidates {
    let pages: Vec<(&str, Vec<Element>)> = ENTRY_PAGES
        .iter()
        .filter_map(|page| {
            let folder = page.rsplit_once('/').map_or("", |(folder, _)| folder);
            Some((folder, elements(&unit.text(page)?)))
        })
        .collect();
    [ICON_RELATION, TOUCH_ICON_RELATION]
        .into_iter()
        .map(|relation| {
            pages
                .iter()
                .flat_map(|(folder, links)| {
                    links
                        .iter()
                        .filter(|link| has_relation(link, relation))
                        .filter_map(|link| linked_file(unit, folder, link.attribute("href")?))
                })
                .collect()
        })
        .collect()
}

#[derive(Deserialize)]
struct ManifestIcon {
    #[serde(rename = "src")]
    source: String,
}

#[derive(Deserialize)]
struct WebManifest {
    #[serde(default, deserialize_with = "known_items")]
    icons: Vec<ManifestIcon>,
}

fn manifest_icons(unit: &Unit<'_>) -> Vec<RelativePath> {
    SERVED_FOLDERS
        .iter()
        .flat_map(|folder| {
            WEB_MANIFESTS.iter().flat_map(move |name| {
                let manifest: Option<WebManifest> = json(unit, &inside(folder, name));
                manifest
                    .into_iter()
                    .flat_map(|manifest| manifest.icons)
                    .filter_map(|icon| linked_file(unit, folder, &icon.source))
            })
        })
        .collect()
}

pub(super) fn website(unit: &Unit<'_>) -> Candidates {
    let conventional = CONVENTIONAL_FAVICONS
        .iter()
        .flat_map(|stem| {
            FAVICON_EXTENSIONS
                .iter()
                .filter_map(move |extension| unit.file(&format!("{stem}.{extension}")))
        })
        .collect();
    let mut groups = linked_icons(unit);
    groups.push(conventional);
    groups.push(manifest_icons(unit));
    groups
}
