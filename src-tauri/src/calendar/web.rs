//! The requests Google is sent, behind a trait the tests fake, and what a
//! failed answer means. A body can only be built from a serde request type
//! (`Form`, `Json`), and nothing here quotes a request or an answer.

use std::collections::BTreeMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::calendar::auth::secret::{AccessToken, Expose};
use crate::util::percent_encode;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// A profile picture is a few kilobytes; anything past this is not one.
const MAX_IMAGE_BYTES: u64 = 256 * 1024;
const CONTENT_TYPE_HEADER: &str = "Content-Type";
const AUTHORIZATION_HEADER: &str = "Authorization";
const JSON_CONTENT_TYPE: &str = "application/json";
const FORM_CONTENT_TYPE: &str = "application/x-www-form-urlencoded";
const TOO_MANY_REQUESTS: u16 = 429;
const UNAUTHORIZED: u16 = 401;
const FIRST_SERVER_ERROR: u16 = 500;
const SUCCESS_STATUSES: std::ops::Range<u16> = 200..300;

/// Why Google could not be read, as the pacing card tells it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CalendarProblem {
    Offline,
    /// Expired or revoked: only connecting again helps.
    Expired,
    RateLimited,
    /// Google answered and said no.
    Refused,
    /// Google failed, or answered something unreadable.
    Failed,
}

/// A URL query or form body: the fields of a request type, each a string,
/// percent-encoded.
pub(super) struct Form(String);

impl Form {
    pub(super) fn encode(request: &impl Serialize) -> Result<Self, CalendarProblem> {
        // The way through JSON refuses any field that is not a string.
        let fields: BTreeMap<String, String> = serde_json::to_vec(request)
            .and_then(|json| serde_json::from_slice(&json))
            .map_err(|_| CalendarProblem::Failed)?;
        let encoded: Vec<String> = fields
            .iter()
            .map(|(name, value)| format!("{name}={}", percent_encode(value, &[])))
            .collect();
        Ok(Self(encoded.join("&")))
    }

    pub(super) fn expose(&self) -> &str {
        &self.0
    }
}

/// A JSON body of a request type.
pub(super) struct Json(String);

impl Json {
    pub(super) fn encode(request: &impl Serialize) -> Result<Self, CalendarProblem> {
        serde_json::to_string(request)
            .map(Self)
            .map_err(|_| CalendarProblem::Failed)
    }

    pub(super) fn expose(&self) -> &str {
        &self.0
    }
}

/// A body can hold tokens, so no `Debug`.
pub(super) struct Reply {
    pub(super) status: u16,
    pub(super) body: String,
}

/// No answer arrived.
#[derive(Debug, Clone, Copy)]
pub(super) struct Unreachable;

pub(super) trait Web {
    fn post_form(&self, url: &str, form: &Form) -> Result<Reply, Unreachable>;

    fn post_json(&self, url: &str, bearer: &AccessToken, json: &Json)
        -> Result<Reply, Unreachable>;

    fn get_json(&self, url: &str, bearer: &AccessToken) -> Result<Reply, Unreachable>;

    /// The bytes of a small public image; `None` when it is missing or too big.
    fn get_image(&self, url: &str) -> Option<Vec<u8>>;
}

/// The real thing, over the HTTP client the app already uses.
pub(super) struct Https(ureq::Agent);

impl Https {
    pub(super) fn new() -> Self {
        let configuration = ureq::Agent::config_builder()
            .timeout_global(Some(REQUEST_TIMEOUT))
            .http_status_as_error(false)
            .build();
        Self(configuration.into())
    }
}

fn read(
    response: Result<ureq::http::Response<ureq::Body>, ureq::Error>,
) -> Result<Reply, Unreachable> {
    let mut response = response.map_err(|_| Unreachable)?;
    let status = response.status().as_u16();
    let body = response
        .body_mut()
        .read_to_string()
        .map_err(|_| Unreachable)?;
    Ok(Reply { status, body })
}

impl Web for Https {
    fn post_form(&self, url: &str, form: &Form) -> Result<Reply, Unreachable> {
        let request = self
            .0
            .post(url)
            .header(CONTENT_TYPE_HEADER, FORM_CONTENT_TYPE);
        read(request.send(form.expose()))
    }

    fn post_json(
        &self,
        url: &str,
        bearer: &AccessToken,
        json: &Json,
    ) -> Result<Reply, Unreachable> {
        let request = self
            .0
            .post(url)
            .header(AUTHORIZATION_HEADER, format!("Bearer {}", bearer.expose()))
            .header(CONTENT_TYPE_HEADER, JSON_CONTENT_TYPE);
        read(request.send(json.expose()))
    }

    fn get_json(&self, url: &str, bearer: &AccessToken) -> Result<Reply, Unreachable> {
        let request = self
            .0
            .get(url)
            .header(AUTHORIZATION_HEADER, format!("Bearer {}", bearer.expose()));
        read(request.call())
    }

    fn get_image(&self, url: &str) -> Option<Vec<u8>> {
        let mut response = self.0.get(url).call().ok()?;
        if !SUCCESS_STATUSES.contains(&response.status().as_u16()) {
            return None;
        }

        response
            .body_mut()
            .with_config()
            .limit(MAX_IMAGE_BYTES)
            .read_to_vec()
            .ok()
    }
}

/// The OAuth endpoints' error names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(from = "String")]
pub(super) enum OAuthError {
    InvalidGrant,
    InvalidClient,
    DeletedClient,
    UnauthorizedClient,
    /// Revoking a token Google no longer knows.
    InvalidToken,
    Other,
}

impl From<String> for OAuthError {
    fn from(name: String) -> Self {
        match name.as_str() {
            "invalid_grant" => Self::InvalidGrant,
            "invalid_client" => Self::InvalidClient,
            "deleted_client" => Self::DeletedClient,
            "unauthorized_client" => Self::UnauthorizedClient,
            "invalid_token" => Self::InvalidToken,
            _ => Self::Other,
        }
    }
}

impl OAuthError {
    /// Only signing in again can fix it.
    fn ends_the_grant(self) -> bool {
        matches!(
            self,
            Self::InvalidGrant
                | Self::InvalidClient
                | Self::DeletedClient
                | Self::UnauthorizedClient
        )
    }
}

/// The calendar API's error reasons.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(from = "String")]
pub(super) enum ApiReason {
    RateLimited,
    Other,
}

impl From<String> for ApiReason {
    fn from(reason: String) -> Self {
        match reason.as_str() {
            "rateLimitExceeded" | "userRateLimitExceeded" => Self::RateLimited,
            _ => Self::Other,
        }
    }
}

#[derive(Deserialize)]
pub(super) struct ApiError {
    reason: ApiReason,
}

impl ApiError {
    pub(super) fn is_rate_limit(&self) -> bool {
        self.reason == ApiReason::RateLimited
    }
}

/// An error answer: the OAuth endpoints name their error, the calendar API
/// lists reasons inside an object.
#[derive(Deserialize)]
struct ErrorBody {
    error: ErrorDetail,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum ErrorDetail {
    OAuth(OAuthError),
    Api {
        #[serde(default)]
        errors: Vec<ApiError>,
    },
}

fn detail(body: &str) -> Option<ErrorDetail> {
    serde_json::from_str::<ErrorBody>(body)
        .ok()
        .map(|body| body.error)
}

/// The OAuth error a failed answer names.
pub(super) fn oauth_error(body: &str) -> Option<OAuthError> {
    match detail(body)? {
        ErrorDetail::OAuth(error) => Some(error),
        ErrorDetail::Api { .. } => None,
    }
}

/// The body of a successful answer, or what the failed one means.
pub(super) fn accepted(reply: Result<Reply, Unreachable>) -> Result<String, CalendarProblem> {
    let Reply { status, body } = reply.map_err(|Unreachable| CalendarProblem::Offline)?;
    if SUCCESS_STATUSES.contains(&status) {
        return Ok(body);
    }

    let detail = detail(&body);
    let is_ended = status == UNAUTHORIZED
        || matches!(detail, Some(ErrorDetail::OAuth(error)) if error.ends_the_grant());
    if is_ended {
        return Err(CalendarProblem::Expired);
    }
    let is_rate_limited = status == TOO_MANY_REQUESTS
        || matches!(&detail, Some(ErrorDetail::Api { errors }) if errors.iter().any(ApiError::is_rate_limit));
    if is_rate_limited {
        return Err(CalendarProblem::RateLimited);
    }

    let is_server_error = status >= FIRST_SERVER_ERROR;
    Err(if is_server_error {
        CalendarProblem::Failed
    } else {
        CalendarProblem::Refused
    })
}
