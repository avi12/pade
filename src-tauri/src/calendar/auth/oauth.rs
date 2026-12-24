//! OAuth 2.0 for an installed app, with PKCE: the sign-in address, the code
//! exchange, access tokens from the refresh token, and revoking. Every request
//! is one of the types here and every answer is parsed into one.
//! <https://developers.google.com/identity/protocols/oauth2/native-app>

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::calendar::auth::client::Client;
use crate::calendar::auth::grant::Grant;
use crate::calendar::auth::redirect::RedirectUri;
use crate::calendar::auth::secret::Expose;
use crate::calendar::auth::secret::{
    AccessToken, AuthorizationCode, ClientId, ClientSecret, CodeVerifier, RefreshToken, SignInState,
};
use crate::calendar::web::{accepted, oauth_error, CalendarProblem, Form, OAuthError, Web};
use crate::util::base64_url_encode;

const AUTHORIZATION_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";

/// Busy times only: no titles, guests or details can be read with it.
const FREE_BUSY_SCOPE: &str = "https://www.googleapis.com/auth/calendar.freebusy";
/// With `PROFILE_SCOPE`, the account's name and picture.
/// Opens the next event itself in the browser: only its address is kept, never
/// a title, guest or detail.
const EVENTS_SCOPE: &str = "https://www.googleapis.com/auth/calendar.events.readonly";
const IDENTITY_SCOPE: &str = "openid";
const PROFILE_SCOPE: &str = "profile";

/// What a sign-in asks for, as the space-separated list the address carries.
struct Scopes;

impl Serialize for Scopes {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(&format_args!(
            "{IDENTITY_SCOPE} {PROFILE_SCOPE} {FREE_BUSY_SCOPE} {EVENTS_SCOPE}"
        ))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum ResponseType {
    Code,
}

/// Without this Google hands out no refresh token.
#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum AccessType {
    Offline,
}

/// Ask again even when the client was granted before, or the answer to a
/// repeated sign-in carries no refresh token.
#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Prompt {
    Consent,
}

#[derive(Serialize)]
enum ChallengeMethod {
    S256,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum GrantType {
    AuthorizationCode,
    RefreshToken,
}

/// SHA-256 of the verifier, in URL-safe base64.
#[derive(Serialize)]
struct CodeChallenge(String);

impl From<&CodeVerifier> for CodeChallenge {
    fn from(verifier: &CodeVerifier) -> Self {
        Self(base64_url_encode(&Sha256::digest(
            verifier.expose().as_bytes(),
        )))
    }
}

#[derive(Serialize)]
struct AuthorizationQuery<'attempt> {
    client_id: &'attempt ClientId,
    redirect_uri: &'attempt RedirectUri,
    response_type: ResponseType,
    scope: Scopes,
    access_type: AccessType,
    prompt: Prompt,
    code_challenge: CodeChallenge,
    code_challenge_method: ChallengeMethod,
    state: &'attempt SignInState,
}

#[derive(Serialize)]
struct ExchangeRequest<'attempt> {
    client_id: &'attempt ClientId,
    client_secret: &'attempt ClientSecret,
    code: &'attempt AuthorizationCode,
    code_verifier: &'attempt CodeVerifier,
    grant_type: GrantType,
    redirect_uri: &'attempt RedirectUri,
}

#[derive(Serialize)]
struct RefreshRequest<'grant> {
    client_id: &'grant ClientId,
    client_secret: &'grant ClientSecret,
    grant_type: GrantType,
    refresh_token: &'grant RefreshToken,
}

#[derive(Serialize)]
struct RevokeRequest<'grant> {
    token: &'grant RefreshToken,
}

#[derive(Deserialize)]
struct Exchanged {
    refresh_token: RefreshToken,
}

#[derive(Deserialize)]
struct Refreshed {
    access_token: AccessToken,
}

/// A random value as 32 hex characters, from the system's generator.
fn random_text() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// The one-time values of one sign-in.
pub(in crate::calendar) struct Attempt {
    /// 64 characters, inside the 43 to 128 PKCE allows.
    verifier: CodeVerifier,
    pub(in crate::calendar) state: SignInState,
}

impl Attempt {
    /// `None` only if the generator's text were unusable, which hex never is.
    pub(in crate::calendar) fn new() -> Option<Self> {
        Some(Self {
            verifier: CodeVerifier::try_from(random_text() + &random_text()).ok()?,
            state: SignInState::try_from(random_text()).ok()?,
        })
    }

    /// The page the system browser opens.
    pub(in crate::calendar) fn authorization_url(
        &self,
        client: &Client,
        redirect_uri: &RedirectUri,
    ) -> Result<String, CalendarProblem> {
        let query = Form::encode(&AuthorizationQuery {
            client_id: &client.client_id,
            redirect_uri,
            response_type: ResponseType::Code,
            scope: Scopes,
            access_type: AccessType::Offline,
            prompt: Prompt::Consent,
            code_challenge: CodeChallenge::from(&self.verifier),
            code_challenge_method: ChallengeMethod::S256,
            state: &self.state,
        })?;
        Ok(format!("{AUTHORIZATION_URL}?{}", query.expose()))
    }
}

/// The parse error is dropped: it can quote the answer.
fn parsed<T: DeserializeOwned>(body: &str) -> Result<T, CalendarProblem> {
    serde_json::from_str(body).map_err(|_| CalendarProblem::Failed)
}

/// Trade the code Google redirected with for the refresh token.
pub(in crate::calendar) fn exchange_code(
    web: &impl Web,
    client: &Client,
    code: &AuthorizationCode,
    attempt: &Attempt,
    redirect_uri: &RedirectUri,
) -> Result<Grant, CalendarProblem> {
    let form = Form::encode(&ExchangeRequest {
        client_id: &client.client_id,
        client_secret: &client.client_secret,
        code,
        code_verifier: &attempt.verifier,
        grant_type: GrantType::AuthorizationCode,
        redirect_uri,
    })?;
    let body = accepted(web.post_form(TOKEN_URL, &form))?;
    let Exchanged { refresh_token } = parsed(&body)?;
    Ok(Grant { refresh_token })
}

/// A fresh access token.
pub(in crate::calendar) fn access_token(
    web: &impl Web,
    client: &Client,
    grant: &Grant,
) -> Result<AccessToken, CalendarProblem> {
    let form = Form::encode(&RefreshRequest {
        client_id: &client.client_id,
        client_secret: &client.client_secret,
        grant_type: GrantType::RefreshToken,
        refresh_token: &grant.refresh_token,
    })?;
    let body = accepted(web.post_form(TOKEN_URL, &form))?;
    parsed::<Refreshed>(&body).map(|refreshed| refreshed.access_token)
}

/// End the grant on Google's side; false when Google did not confirm. A grant
/// Google no longer knows is already ended.
pub(in crate::calendar) fn revoke(web: &impl Web, grant: &Grant) -> bool {
    let Ok(form) = Form::encode(&RevokeRequest {
        token: &grant.refresh_token,
    }) else {
        return false;
    };
    let reply = web.post_form(REVOKE_URL, &form);
    let is_already_gone = matches!(
        &reply,
        Ok(reply) if oauth_error(&reply.body) == Some(OAuthError::InvalidToken)
    );
    is_already_gone || accepted(reply).is_ok()
}
