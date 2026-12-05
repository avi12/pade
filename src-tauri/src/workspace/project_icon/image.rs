//! Pictures: which bytes are an image PADE will show, how large each is, and
//! which of several fits the shown size best.

use crate::platform::preview::data_url;
use crate::workspace::project_icon::files::{Project, RelativePath};
use crate::workspace::project_icon::markup::elements;

/// The largest picture inlined as a project icon.
const MAXIMUM_ICON_BYTES: u64 = 512 * 1024;
/// How many pictures one declaration may offer before the rest are ignored.
const MAXIMUM_CANDIDATES: usize = 48;
/// The file extensions an icon may carry.
pub(super) const ICON_EXTENSIONS: &[&str] = &["png", "svg", "ico", "webp", "jpg", "jpeg"];

const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
const PNG_WIDTH_OFFSET: usize = 16;
const PNG_HEIGHT_OFFSET: usize = 20;
const ICO_SIGNATURE: &[u8] = &[0, 0, 1, 0];
const ICO_COUNT_OFFSET: usize = 4;
const ICO_DIRECTORY_OFFSET: usize = 6;
const ICO_ENTRY_BYTES: usize = 16;
/// What a zero width byte in an icon directory means.
const ICO_ZERO_SIZE: u32 = 256;
const JPEG_SIGNATURE: &[u8] = &[0xff, 0xd8, 0xff];
const JPEG_MARKER: u8 = 0xff;
const JPEG_FRAME_MARKERS: [u8; 3] = [0xc0, 0xc1, 0xc2];
/// From a frame marker to its height: marker, segment length, precision.
const JPEG_HEIGHT_OFFSET: usize = 5;
const JPEG_WIDTH_OFFSET: usize = 7;
const RIFF_SIGNATURE: &[u8] = b"RIFF";
const WEBP_SIGNATURE: &[u8] = b"WEBP";
const WEBP_FORM_OFFSET: usize = 8;
/// A logo is at most this many times as long as it is short; past it the
/// picture is a banner or a wordmark.
const MAXIMUM_LOGO_ASPECT: f64 = 2.0;
/// A `viewBox` is `min-x min-y width height`.
const VIEW_BOX_SIZE_OFFSET: usize = 2;

/// The picture formats shown, each proven by its bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ImageFormat {
    Png,
    Jpeg,
    Webp,
    Ico,
    Svg,
}

impl ImageFormat {
    fn sniff(bytes: &[u8]) -> Option<Self> {
        if bytes.starts_with(PNG_SIGNATURE) {
            return Some(Self::Png);
        }
        if bytes.starts_with(JPEG_SIGNATURE) {
            return Some(Self::Jpeg);
        }
        if bytes.starts_with(ICO_SIGNATURE) {
            return Some(Self::Ico);
        }
        let is_webp = bytes.starts_with(RIFF_SIGNATURE)
            && bytes
                .get(WEBP_FORM_OFFSET..)
                .is_some_and(|form| form.starts_with(WEBP_SIGNATURE));
        if is_webp {
            return Some(Self::Webp);
        }
        is_svg(bytes).then_some(Self::Svg)
    }

    const fn mime(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Webp => "image/webp",
            Self::Ico => "image/x-icon",
            Self::Svg => "image/svg+xml",
        }
    }
}

/// Whether the text's first element, past any prolog and comments, is `<svg`.
fn is_svg(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    let mut rest = text.trim_start_matches('\u{feff}').trim_start();
    loop {
        let is_prolog = rest.starts_with("<?") || rest.starts_with("<!");
        let skipped_to = if rest.starts_with("<!--") {
            "-->"
        } else if is_prolog {
            ">"
        } else {
            return rest.starts_with("<svg");
        };
        let Some((_, after)) = rest.split_once(skipped_to) else {
            return false;
        };
        rest = after.trim_start();
    }
}

/// How well a picture's size suits the shown size; smaller is better. Anything
/// at least as large (the closest first) beats anything that would be upscaled.
/// A vector picture is exact at every size.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Fit {
    Covers(u32),
    Upscaled(u32),
}

impl Fit {
    fn rating(size: u32, target: u32) -> Self {
        let is_large_enough = size >= target;
        if is_large_enough {
            Self::Covers(size - target)
        } else {
            Self::Upscaled(target - size)
        }
    }
}

fn number<const WIDTH: usize>(bytes: &[u8], offset: usize) -> Option<[u8; WIDTH]> {
    bytes.get(offset..offset + WIDTH)?.try_into().ok()
}

fn png_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    let width = u32::from_be_bytes(number(bytes, PNG_WIDTH_OFFSET)?);
    let height = u32::from_be_bytes(number(bytes, PNG_HEIGHT_OFFSET)?);
    Some((width, height))
}

/// The best fit among the pictures an `.ico` holds.
fn ico_fit(bytes: &[u8], target: u32) -> Option<Fit> {
    let count = u16::from_le_bytes(number(bytes, ICO_COUNT_OFFSET)?);
    bytes
        .get(ICO_DIRECTORY_OFFSET..)?
        .as_chunks::<ICO_ENTRY_BYTES>()
        .0
        .iter()
        .take(usize::from(count))
        .filter_map(|entry| entry.first())
        .map(|width| match u32::from(*width) {
            0 => ICO_ZERO_SIZE,
            size => size,
        })
        .map(|size| Fit::rating(size, target))
        .min()
}

fn jpeg_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    let start = bytes.windows(2).position(
        |pair| matches!(pair, [JPEG_MARKER, marker] if JPEG_FRAME_MARKERS.contains(marker)),
    )?;
    let height = u16::from_be_bytes(number(bytes, start + JPEG_HEIGHT_OFFSET)?);
    let width = u16::from_be_bytes(number(bytes, start + JPEG_WIDTH_OFFSET)?);
    Some((u32::from(width), u32::from(height)))
}

/// A vector picture's own proportions, from its `viewBox`, else its size.
fn svg_dimensions(bytes: &[u8]) -> Option<(f64, f64)> {
    let elements = elements(std::str::from_utf8(bytes).ok()?);
    let root = elements.iter().find(|element| element.is_named("svg"))?;
    let view_box = root.attribute("viewBox").and_then(|view_box| {
        let mut sizes = view_box
            .split([' ', ','])
            .filter(|part| !part.is_empty())
            .skip(VIEW_BOX_SIZE_OFFSET)
            .map(str::parse::<f64>);
        Some((sizes.next()?.ok()?, sizes.next()?.ok()?))
    });
    view_box.or_else(|| {
        let length = |name| root.attribute(name)?.trim_end_matches("px").parse().ok();
        Some((length("width")?, length("height")?))
    })
}

/// Whether the file is a picture shaped like a logo rather than a banner. One
/// whose proportions can't be read is given the benefit of the doubt.
pub(super) fn is_logo_shaped(project: &Project, path: &RelativePath) -> bool {
    let Some(bytes) = project.bytes(path, MAXIMUM_ICON_BYTES) else {
        return false;
    };
    let Some(format) = ImageFormat::sniff(&bytes) else {
        return false;
    };
    let raster = |(width, height)| (f64::from(width), f64::from(height));
    let dimensions = match format {
        ImageFormat::Svg => svg_dimensions(&bytes),
        ImageFormat::Png => png_dimensions(&bytes).map(raster),
        ImageFormat::Jpeg => jpeg_dimensions(&bytes).map(raster),
        ImageFormat::Ico | ImageFormat::Webp => None,
    };
    dimensions
        .is_none_or(|(width, height)| width.max(height) <= width.min(height) * MAXIMUM_LOGO_ASPECT)
}

fn longest(dimensions: Option<(u32, u32)>, target: u32) -> Option<Fit> {
    dimensions.map(|(width, height)| Fit::rating(width.max(height), target))
}

/// How a picture fits `target`. A format whose size isn't read (WebP) counts
/// as just upscaled, so a measured picture that covers is preferred over it.
fn fit(format: ImageFormat, bytes: &[u8], target: u32) -> Fit {
    let measured = match format {
        ImageFormat::Svg => Some(Fit::Covers(0)),
        ImageFormat::Ico => ico_fit(bytes, target),
        ImageFormat::Png => longest(png_dimensions(bytes), target),
        ImageFormat::Jpeg => longest(jpeg_dimensions(bytes), target),
        ImageFormat::Webp => None,
    };
    measured.unwrap_or(Fit::Upscaled(1))
}

/// The picture chosen from one group of candidates.
pub(super) struct Picture {
    pub(super) file: RelativePath,
    pub(super) data_url: String,
}

/// Whichever candidate fits `target` best, the earlier one
/// winning a tie; `None` when none is a readable picture.
pub(super) fn best_picture(
    project: &Project,
    candidates: &[RelativePath],
    target: u32,
) -> Option<Picture> {
    let (path, format, bytes) = candidates
        .iter()
        .filter(|path| ICON_EXTENSIONS.contains(&path.extension().as_str()))
        .take(MAXIMUM_CANDIDATES)
        .filter_map(|path| {
            let bytes = project.bytes(path, MAXIMUM_ICON_BYTES)?;
            Some((path, ImageFormat::sniff(&bytes)?, bytes))
        })
        .min_by_key(|(_, format, bytes)| fit(*format, bytes, target))?;
    Some(Picture {
        file: path.clone(),
        data_url: data_url(format.mime(), &bytes),
    })
}
