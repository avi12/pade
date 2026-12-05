use crate::platform::preview::data_url;
use crate::workspace::project_icon::files::RelativePath;
use crate::workspace::project_icon::resolve::resolve_icon;
use crate::workspace::project_icon::{IconPixels, IconSource};
use std::fs;
use std::path::PathBuf;

const SVG: &[u8] = b"<?xml version=\"1.0\"?><!-- a --><svg xmlns=\"x\"/>";
const SHOWN_PIXELS: u32 = 20;
/// Picture sizes: below, just above, and well above the shown size.
const SMALL: u32 = 16;
const NEAREST_BELOW: u32 = 18;
const WANTED: u32 = 32;
const MEDIUM: u32 = 48;
const LARGE: u32 = 128;
const HUGE: u32 = 512;
const OVER_THE_PICTURE_CAP_BYTES: usize = 600 * 1024;
const IMPLAUSIBLE_PIXELS: u32 = 4096;

/// A throwaway project folder, removed when dropped.
struct Fixture(PathBuf);

impl Fixture {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!("pade-icon-{}-{name}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        Self(root)
    }

    fn write(&self, relative: &str, content: impl AsRef<[u8]>) -> &Self {
        let path = self.0.join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
        self
    }

    fn icon(&self) -> Option<String> {
        resolve_icon(&self.0, SHOWN_PIXELS).map(|icon| icon.data_url)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        // A leftover scratch folder doesn't fail the test.
        fs::remove_dir_all(&self.0).ok();
    }
}

/// A PNG header declaring a square of `size`.
fn png(size: u32) -> Vec<u8> {
    let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
    bytes.extend(size.to_be_bytes());
    bytes.extend(size.to_be_bytes());
    bytes
}

fn png_url(size: u32) -> Option<String> {
    Some(data_url("image/png", &png(size)))
}

/// Writes the manifests and pictures, then expects the picture of `size`.
fn assert_picks(name: &str, manifests: &[(&str, &str)], pictures: &[(&str, u32)], size: u32) {
    let fixture = Fixture::new(name);
    for (path, content) in manifests {
        fixture.write(path, content);
    }
    for (path, pixels) in pictures {
        fixture.write(path, png(*pixels));
    }
    assert_eq!(fixture.icon(), png_url(size), "{name}");
}

#[test]
fn the_closest_size_that_needs_no_upscaling_wins() {
    let manifest = r#"{"manifest_version":3,"icons":{"16":"i/16.png","48":"i/48.png"},
        "action":{"default_icon":{"128":"i/128.png"}}}"#;
    let pictures = [
        ("i/16.png", SMALL),
        ("i/48.png", MEDIUM),
        ("i/128.png", LARGE),
    ];
    assert_picks("closest", &[("manifest.json", manifest)], &pictures, MEDIUM);
    let small = [("i/16.png", SMALL), ("i/48.png", NEAREST_BELOW)];
    assert_picks(
        "below",
        &[("manifest.json", manifest)],
        &small,
        NEAREST_BELOW,
    );
}

#[test]
fn a_website_shows_the_favicon_its_entry_page_links() {
    let page = r#"<head><!-- <link rel="icon" href="/no.png"> -->
        <link rel="shortcut icon" href="%sveltekit.assets%/brand.png?v=2"></head>"#;
    let pictures = [("static/brand.png", WANTED), ("static/favicon.png", LARGE)];
    assert_picks("linked", &[("src/app.html", page)], &pictures, WANTED);
    assert_picks(
        "conventional",
        &[],
        &[("public/favicon.png", WANTED)],
        WANTED,
    );
    let manifest = r#"{"icons":[{"src":"/a.png"}]}"#;
    let manifests = [("public/site.webmanifest", manifest)];
    assert_picks(
        "webmanifest",
        &manifests,
        &[("public/a.png", WANTED)],
        WANTED,
    );
}

#[test]
fn a_wxt_project_reads_its_icons_without_running_its_config() {
    let config =
        "export default defineConfig({\n  srcDir: 'src',\n  modules: ['@wxt-dev/auto-icons'],\n});";
    let pictures = [
        ("public/icon/16.png", SMALL),
        ("public/icon/32.png", WANTED),
        ("src/assets/icon.png", HUGE),
    ];
    assert_picks("wxt", &[("wxt.config.ts", config)], &pictures, WANTED);
    let generated = [("src/assets/icon.png", WANTED)];
    assert_picks(
        "auto-icons",
        &[("wxt.config.ts", config)],
        &generated,
        WANTED,
    );
}

#[test]
fn editor_extensions_show_their_declared_icon() {
    let package = r#"{"engines":{"vscode":"^1"},"icon":"media/icon.png"}"#;
    let pictures = [("media/icon.png", LARGE)];
    assert_picks("vscode", &[("package.json", package)], &pictures, LARGE);
    let fixture = Fixture::new("intellij");
    fixture.write("src/main/resources/META-INF/pluginIcon.svg", SVG);
    assert_eq!(fixture.icon(), Some(data_url("image/svg+xml", SVG)));
}

#[test]
fn desktop_shells_show_their_bundle_icon() {
    let tauri = r#"{"bundle":{"icon":["icons/32x32.png","icons/128x128.png","icons/a.icns"]}}"#;
    let pictures = [
        ("src-tauri/icons/32x32.png", WANTED),
        ("src-tauri/icons/128x128.png", LARGE),
        ("public/favicon.png", SMALL),
    ];
    assert_picks(
        "tauri",
        &[("src-tauri/tauri.conf.json", tauri)],
        &pictures,
        WANTED,
    );
    let electron = r#"{"devDependencies":{"electron":"1"},"build":{"win":{"icon":"art/app"}}}"#;
    let pictures = [("art/app.png", WANTED)];
    assert_picks("electron", &[("package.json", electron)], &pictures, WANTED);
    let builder = "directories:\n  buildResources: res\n";
    let manifests = [("electron-builder.yml", builder)];
    assert_picks("builder", &manifests, &[("res/icon.png", WANTED)], WANTED);
    let pictures = [("build/appicon.png", WANTED)];
    assert_picks("wails", &[("wails.json", "{}")], &pictures, WANTED);
}

#[test]
fn mobile_apps_show_their_launcher_icon() {
    let android = r#"<manifest><application android:icon="@mipmap/ic_launcher"/></manifest>"#;
    let pictures = [
        ("app/src/main/res/mipmap-mdpi/ic_launcher.png", MEDIUM),
        ("app/src/main/res/mipmap-xxxhdpi/ic_launcher.png", HUGE),
    ];
    let manifests = [("app/src/main/AndroidManifest.xml", android)];
    assert_picks("android", &manifests, &pictures, MEDIUM);
    let contents = r#"{"images":[{"filename":"a.png"},{"idiom":"mac"}]}"#;
    let set = "ios/Runner/Assets.xcassets/AppIcon.appiconset";
    let (json, picture) = (format!("{set}/Contents.json"), format!("{set}/a.png"));
    assert_picks("apple", &[(&json, contents)], &[(&picture, WANTED)], WANTED);
    let pubspec = "flutter_launcher_icons:\n  image_path: \"assets/logo.png\"\n";
    let pictures = [("assets/logo.png", WANTED)];
    assert_picks("flutter", &[("pubspec.yaml", pubspec)], &pictures, WANTED);
}

#[test]
fn dotnet_projects_show_their_application_package_or_manifest_icon() {
    let application = "<Project><PropertyGroup><OutputType>WinExe</OutputType>\
        <ApplicationIcon>..\\art\\app.png</ApplicationIcon></PropertyGroup></Project>";
    let manifests = [("App/App.csproj", application)];
    assert_picks(
        "application",
        &manifests,
        &[("art/app.png", WANTED)],
        WANTED,
    );
    let package = r#"<Project><PackageIcon>pack.png</PackageIcon>
        <None Include="..\pack.png" Pack="true"/></Project>"#;
    let manifests = [("Lib/Lib.csproj", package)];
    assert_picks("package", &manifests, &[("pack.png", WANTED)], WANTED);
    let appx = r#"<Package><uap:VisualElements Square44x44Logo="Images\Small.png"/></Package>"#;
    let pictures = [
        ("App/Images/Small.targetsize-24.png", WANTED),
        ("App/Images/Small.scale-400.png", LARGE),
    ];
    assert_picks(
        "appx",
        &[("App/Package.appxmanifest", appx)],
        &pictures,
        WANTED,
    );
}

#[test]
fn packaging_metadata_names_an_icon() {
    let cargo = "[package]\nname = \"a\"\n[package.metadata.bundle]\nicon = [\"art/a.png\"]\n";
    assert_picks(
        "cargo",
        &[("Cargo.toml", cargo)],
        &[("art/a.png", WANTED)],
        WANTED,
    );
    let python = "[tool.briefcase.app.a]\nicon = \"art/a\"\n";
    let pictures = [("art/a-32.png", WANTED)];
    assert_picks(
        "briefcase",
        &[("pyproject.toml", python)],
        &pictures,
        WANTED,
    );
    let specification = "exe = EXE(\n  icon='a.png',\n)";
    assert_picks(
        "spec",
        &[("a.spec", specification)],
        &[("a.png", WANTED)],
        WANTED,
    );
    let resource = [("src/a.rc", "IDI_APP ICON \"a.png\"")];
    assert_picks("resource", &resource, &[("src/a.png", WANTED)], WANTED);
}

#[test]
fn a_monorepo_shows_its_main_apps_icon_not_a_librarys() {
    let package = r#"{"name":"a"}"#;
    let manifests = [
        ("package.json", package),
        ("packages/kit/package.json", package),
        ("apps/web/package.json", package),
    ];
    let pictures = [
        ("packages/kit/public/favicon.png", LARGE),
        ("apps/web/public/favicon.png", WANTED),
    ];
    assert_picks("monorepo", &manifests, &pictures, WANTED);
    let manifests = [
        ("packages/kit/package.json", package),
        ("packages/dark/package.json", package),
        ("packages/dark/wxt.config.ts", ""),
    ];
    let pictures = [
        ("packages/kit/public/favicon.png", LARGE),
        ("packages/dark/public/icon/48.png", MEDIUM),
    ];
    assert_picks("app-shell", &manifests, &pictures, MEDIUM);
}

#[test]
fn nothing_outside_the_project_is_read() {
    let outside = Fixture::new("outside");
    let page = r#"<link rel="icon" href="../secret.png">"#;
    outside
        .write("secret.png", png(WANTED))
        .write("project/index.html", page);
    assert_eq!(resolve_icon(&outside.0.join("project"), SHOWN_PIXELS), None);

    let root = RelativePath::default();
    for written in [
        "../a.png",
        "C:/a.png",
        "//server/a.png",
        "/a.png",
        "a.png:stream",
    ] {
        assert_eq!(root.join(written), None, "{written}");
    }
}

#[test]
fn a_file_that_is_not_a_picture_or_is_too_large_is_not_shown() {
    let fake = Fixture::new("fake");
    fake.write("favicon.png", "<html>not a picture</html>");
    assert_eq!(fake.icon(), None);

    let large = Fixture::new("large");
    let mut bytes = png(WANTED);
    bytes.resize(OVER_THE_PICTURE_CAP_BYTES, 0);
    large.write("favicon.png", bytes);
    assert_eq!(large.icon(), None);
}

#[test]
fn only_a_plausible_shown_size_is_accepted() {
    assert!(IconPixels::try_from(SHOWN_PIXELS).is_ok());
    assert!(IconPixels::try_from(0).is_err());
    assert!(IconPixels::try_from(IMPLAUSIBLE_PIXELS).is_err());
}

#[test]
fn a_readme_header_logo_is_found_past_badges_and_screenshots() {
    let readme = "# tool\n\n[![npm](https://img.shields.io/npm/v/tool)](x)\n\n\
        ![The tool running](art/screenshot.png)\n\n\
        <img src=\"art/mark.png\" alt=\"The tool logo\" width=\"96\">\n";
    let pictures = [("art/screenshot.png", HUGE), ("art/mark.png", WANTED)];
    assert_picks("readme", &[("README.md", readme)], &pictures, WANTED);

    let late = "# tool\n## Usage\ntext\n## More\n![logo](art/mark.png)\n";
    let fixture = Fixture::new("readme-late");
    fixture
        .write("README.md", late)
        .write("art/mark.png", png(WANTED));
    assert_eq!(fixture.icon(), None);
}

#[test]
fn a_readme_link_into_its_own_repository_is_read_locally() {
    let fixture = Fixture::new("readme-raw");
    let commands: [&[&str]; 2] = [
        &["init", "-q"],
        &["remote", "add", "origin", "git@github.com:me/tool.git"],
    ];
    let is_git_ready = commands.iter().all(|arguments| {
        crate::util::command("git")
            .arg("-C")
            .arg(&fixture.0)
            .args(*arguments)
            .status()
            .is_ok_and(|status| status.success())
    });
    if !is_git_ready {
        return;
    }
    let readme =
        "# tool\n<img src=\"https://raw.githubusercontent.com/me/tool/main/ide/icon.svg\" \
        alt=\"The tool logo\" width=\"96\">\n";
    fixture
        .write("README.md", readme)
        .write("ide/icon.svg", SVG);
    assert_eq!(fixture.icon(), Some(data_url("image/svg+xml", SVG)));
}

#[test]
fn a_file_naming_itself_the_logo_is_found() {
    let pictures = [("public/img/logo/avi.png", WANTED)];
    assert_picks("logo-folder", &[], &pictures, WANTED);
    let pictures = [
        ("assets/app-icon-32.png", WANTED),
        ("assets/app-icon-512.png", HUGE),
    ];
    assert_picks("app-icon", &[], &pictures, WANTED);
    let pictures = [("deep/er/logo.png", LARGE), ("assets/logo.png", WANTED)];
    assert_picks("conventional-first", &[], &pictures, WANTED);
}

#[test]
fn icon_sets_other_brands_and_documentation_pictures_are_not_the_logo() {
    let rejected: &[(&str, &[&str])] = &[
        (
            "set",
            &[
                "src/icons/files/rust.png",
                "src/icons/files/go.png",
                "src/icons/save.png",
                "src/icons/open.png",
                "src/icons/find.png",
                "src/icons/app.png",
            ],
        ),
        (
            "partners",
            &[
                "assets/logos/a.png",
                "assets/logos/b.png",
                "assets/logos/c.png",
                "assets/logos/d.png",
                "assets/logos/e.png",
            ],
        ),
        (
            "other-brand",
            &["assets/google-logo.png", "src/icons/search.png"],
        ),
        (
            "elsewhere",
            &[
                "docs/logo.png",
                "examples/a/icon.png",
                "test/fixtures/logo.png",
                "screenshots/icon.png",
                "node_modules/a/logo.png",
                "assets/photo.png",
                "profile/Default/Extensions/a/icon.png",
            ],
        ),
    ];
    for (name, paths) in rejected {
        let fixture = Fixture::new(name);
        for path in *paths {
            fixture.write(path, png(WANTED));
        }
        assert_eq!(fixture.icon(), None, "{name}");
    }
}

#[test]
fn a_banner_shaped_logo_is_passed_over() {
    let fixture = Fixture::new("banner");
    fixture.write("assets/logo.svg", "<svg viewBox=\"0 0 400 80\"/>");
    assert_eq!(fixture.icon(), None);
}

#[test]
fn a_declared_icon_beats_a_named_logo() {
    let pictures = [("public/favicon.png", WANTED), ("assets/logo.png", LARGE)];
    assert_picks("declared-first", &[], &pictures, WANTED);
}

#[test]
fn each_step_of_the_chain_answers_in_turn_and_records_itself() {
    let fixture = Fixture::new("chain");
    let chosen = || resolve_icon(&fixture.0, SHOWN_PIXELS).map(|icon| (icon.source, icon.file));
    let expect = |source, file: &str| Some((source, file.to_string()));

    fixture.write("assets/logo.png", png(WANTED));
    assert_eq!(chosen(), expect(IconSource::Named, "assets/logo.png"));

    fixture.write("art/mark.png", png(WANTED));
    fixture.write("README.md", "![logo](art/mark.png)");
    assert_eq!(chosen(), expect(IconSource::Readme, "art/mark.png"));

    fixture.write("apps/web/package.json", "{}");
    fixture.write("apps/web/public/favicon.png", png(WANTED));
    let member = "apps/web/public/favicon.png";
    assert_eq!(chosen(), expect(IconSource::Member, member));

    // An unreadable candidate gives way to the next step.
    fixture.write("public/favicon.png", "not a picture");
    assert_eq!(chosen(), expect(IconSource::Member, member));

    fixture.write("public/favicon.png", png(WANTED));
    assert_eq!(chosen(), expect(IconSource::Declared, "public/favicon.png"));
}
