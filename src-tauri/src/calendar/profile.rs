//! Who is connected: the account's full name and picture, from Google's
//! userinfo. The picture is read here and handed over as a data address, since
//! the windows may not load images from the web.
//! <https://developers.google.com/identity/openid-connect/openid-connect#obtainuserinfo>

use serde::{Deserialize, Serialize};

use crate::calendar::client::Client;
use crate::calendar::grant::Grant;
use crate::calendar::oauth::access_token;
use crate::calendar::web::{accepted, Web};
use crate::util::base64_encode;

const USER_INFO_URL: &str = "https://openidconnect.googleapis.com/v1/userinfo";
const HTTPS_PREFIX: &str = "https://";

/// The magic numbers that start the two picture formats Google serves.
const JPEG_START: [u8; 3] = [0xFF, 0xD8, 0xFF];
const PNG_START: [u8; 4] = [0x89, 0x50, 0x4E, 0x47];

/// The account a connection belongs to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Profile {
    pub(super) name: String,
    /// A `data:` address, `None` when the account has no readable picture.
    pub(super) picture: Option<String>,
}

#[derive(Deserialize)]
struct UserInfo {
    name: String,
    picture: Option<String>,
}

/// The `data:` address of an image, by the format its first bytes name.
fn data_address(image: &[u8]) -> Option<String> {
    let media_type = if image.starts_with(&JPEG_START) {
        "image/jpeg"
    } else if image.starts_with(&PNG_START) {
        "image/png"
    } else {
        return None;
    };
    Some(format!("data:{media_type};base64,{}", base64_encode(image)))
}

/// The profile for a body Google answered with, the picture fetched by `web`.
fn profile_of(web: &impl Web, body: &str) -> Option<Profile> {
    let UserInfo { name, picture } = serde_json::from_str(body).ok()?;
    let name = name.trim().to_owned();
    if name.is_empty() {
        return None;
    }

    let picture = picture
        .filter(|address| address.starts_with(HTTPS_PREFIX))
        .and_then(|address| web.get_image(&address))
        .and_then(|image| data_address(&image));
    Some(Profile { name, picture })
}

/// The connected account's profile, `None` when it can't be read - a grant made
/// before the profile was asked for has no right to it, so reading it fails
/// until the user connects again.
pub(super) fn read_profile(web: &impl Web, client: &Client, grant: &Grant) -> Option<Profile> {
    let token = access_token(web, client, grant).ok()?;
    let body = accepted(web.get_json(USER_INFO_URL, &token)).ok()?;
    profile_of(web, &body)
}
