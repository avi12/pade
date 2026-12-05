//! The logo heading a README. A link into this repository on GitHub is read as
//! the local file; nothing is ever fetched.

use crate::vcs::remote::remote_url;
use crate::workspace::project_icon::discovery::words::{is_claim, words};
use crate::workspace::project_icon::files::{Project, RelativePath};
use crate::workspace::project_icon::image::is_logo_shaped;
use crate::workspace::project_icon::markup::{elements, Element};
use crate::workspace::project_icon::sources::Candidates;

const README_NAMES: &[&str] = &["README.md", "readme.md", "Readme.md"];
/// How far down a README its header reaches.
const HEADER_LINES: usize = 40;
const SECTION_HEADING: &str = "## ";
/// The widest an image may be drawn and still pass for a logo by size alone.
const MAXIMUM_LOGO_WIDTH: u32 = 256;
/// What badges, pictures of the product and other people's images say.
const OTHER_IMAGE_MARKS: &[&str] = &[
    "badge",
    "shields.io",
    "screenshot",
    "screen-shot",
    "screen shot",
    "demo",
    "preview",
    "banner",
    "sponsor",
    "avatar",
    "contributor",
    "workflows/",
    "coverage",
    "buymeacoffee",
    "ko-fi",
];
const RAW_HOST: &str = "https://raw.githubusercontent.com/";
const GITHUB_HOST: &str = "https://github.com/";
const GITHUB_FILE_VIEWS: &[&str] = &["raw", "blob"];
const BRANCH_REFERENCE_PREFIX: &str = "refs/heads/";

/// Markdown images rewritten as tags, so both spellings read in order.
fn as_tags(markdown: &str) -> String {
    let mut parts = markdown.split("![");
    let mut tagged = parts.next().unwrap_or_default().to_string();
    for part in parts {
        let image = part.split_once("](").and_then(|(alternative, rest)| {
            let (target, after) = rest.split_once(')')?;
            let source = target.split_whitespace().next()?;
            let alternative = alternative.replace('"', "");
            Some(format!(
                "<img alt=\"{alternative}\" src=\"{source}\">{after}"
            ))
        });
        tagged.push_str(image.as_deref().unwrap_or(part));
    }
    tagged
}

fn header(readme: &str) -> String {
    let mut sections = 0;
    let lines: Vec<&str> = readme
        .lines()
        .take(HEADER_LINES)
        .take_while(|line| {
            sections += usize::from(line.starts_with(SECTION_HEADING));
            sections < 2
        })
        .collect();
    lines.join("\n")
}

/// Whether an image reads as the project's logo: it says logo or icon, carries
/// the project's name, or is drawn small - and is not a badge or a screenshot.
fn is_logo(image: &Element, source: &str, project_name: &str) -> bool {
    let alternative = image.attribute("alt").unwrap_or_default();
    let said = format!("{alternative} {source}").to_ascii_lowercase();
    let is_other_image = OTHER_IMAGE_MARKS.iter().any(|mark| said.contains(mark));
    if is_other_image {
        return false;
    }
    let file = source.rsplit('/').next().unwrap_or_default();
    let stem = file.split('.').next().unwrap_or_default();
    let folder = source.rsplit('/').nth(1).unwrap_or_default();
    let is_claimed = [alternative, stem, folder]
        .iter()
        .any(|text| words(text).iter().any(|word| is_claim(word)));
    let own = words(project_name);
    let is_namesake = !own.is_empty() && (words(stem) == own || words(alternative) == own);
    let is_drawn_small = image
        .attribute("width")
        .and_then(|width| width.parse::<u32>().ok())
        .is_some_and(|width| width <= MAXIMUM_LOGO_WIDTH);
    is_claimed || is_namesake || is_drawn_small
}

/// The path inside this repository that a GitHub file URL names.
fn repository_path<'source>(source: &'source str, repository: &str) -> Option<&'source str> {
    let repository = repository.strip_prefix(GITHUB_HOST)?;
    let (rest, is_raw_host) = match source.strip_prefix(RAW_HOST) {
        Some(rest) => (rest, true),
        None => (source.strip_prefix(GITHUB_HOST)?, false),
    };
    let own = rest.get(..repository.len())?;
    if !own.eq_ignore_ascii_case(repository) {
        return None;
    }
    let mut rest = rest.get(repository.len()..)?.strip_prefix('/')?;
    if !is_raw_host {
        let (view, after) = rest.split_once('/')?;
        if !GITHUB_FILE_VIEWS.contains(&view) {
            return None;
        }
        rest = after;
    }
    let rest = rest.strip_prefix(BRANCH_REFERENCE_PREFIX).unwrap_or(rest);
    let (_reference, path) = rest.split_once('/')?;
    Some(path)
}

fn local_file(project: &Project, source: &str) -> Option<RelativePath> {
    let source = source.split(['?', '#']).next()?;
    let written = if source.contains("://") {
        let repository = remote_url(project.root().to_str()?)?;
        repository_path(source, &repository)?
    } else {
        source.trim_start_matches('/')
    };
    RelativePath::default()
        .join(&written.replace("%20", " "))
        .filter(|path| project.is_file(path))
}

pub(in crate::workspace::project_icon) fn header_logo(project: &Project) -> Candidates {
    let root = RelativePath::default();
    let Some(readme) = README_NAMES
        .iter()
        .find_map(|name| project.text(&root.join(name)?))
    else {
        return Vec::new();
    };
    let name = project.name().unwrap_or_default();
    elements(&as_tags(&header(&readme)))
        .iter()
        .filter(|element| element.is_named("img") || element.is_named("source"))
        .filter_map(|image| {
            let source = image
                .attribute("src")
                .or_else(|| image.attribute("srcset")?.split_whitespace().next())?;
            is_logo(image, source, name)
                .then(|| local_file(project, source))
                .flatten()
        })
        .filter(|path| is_logo_shaped(project, path))
        .map(|path| vec![path])
        .collect()
}

#[cfg(test)]
mod tests {
    use crate::workspace::project_icon::discovery::readme::repository_path;

    const REPOSITORY: &str = "https://github.com/me/tool";

    #[test]
    fn only_this_repositorys_github_links_name_a_local_file() {
        for source in [
            "https://raw.githubusercontent.com/Me/Tool/main/art/a.svg",
            "https://raw.githubusercontent.com/me/tool/refs/heads/main/art/a.svg",
            "https://github.com/me/tool/blob/main/art/a.svg",
            "https://github.com/me/tool/raw/v1/art/a.svg",
        ] {
            assert_eq!(repository_path(source, REPOSITORY), Some("art/a.svg"));
        }
        for source in [
            "https://raw.githubusercontent.com/me/other/main/a.svg",
            "https://raw.githubusercontent.com/me/toolbox/main/a.svg",
            "https://github.com/me/tool/issues/1/a.svg",
            "https://example.com/me/tool/main/a.svg",
        ] {
            assert_eq!(repository_path(source, REPOSITORY), None, "{source}");
        }
    }
}
