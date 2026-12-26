//! Claude usage adapter: the stored OAuth login, the account's windows, credits and prepaid balance, and the claude.ai OAuth request every Claude endpoint shares.

pub(super) mod boost;
pub(super) mod response;

use crate::usage::claude::boost::{usage_boost, CachedFlags};
use crate::usage::claude::response::{
    collect_windows, credit_balance, credits_state, uncapped_credits_spend, ClaudeUsage,
    PrepaidCredits,
};
use crate::usage::readings::{
    AccountUsage, BillingAccount, CreditBalance, CreditsState, NoReadingReason, RequestFailure,
};
use crate::usage::sign_in::{parse_usage_body, read_sign_in, sign_in_field};
use crate::usage::transport::{
    curl_json, CurlRequest, HeaderToken, AUTHORIZATION_HEADER, USER_AGENT_HEADER,
};
use crate::usage::{
    local_source, plan_label, Usage, CLAUDE_OAUTH_SOURCE, CLAUDE_PLAN,
    USAGE_REQUEST_TIMEOUT_SECONDS,
};
use crate::util::lenient;
use crate::util::validated::Refusal;
use crate::util::{home_directory, now_milliseconds, read_json};
use serde::Deserialize;
use std::path::PathBuf;

/// The local Claude Code credentials file, `~/.claude/.credentials.json`.
const CLAUDE_CREDENTIALS_RELATIVE_PATH: &str = ".claude/.credentials.json";

fn claude_credentials_path() -> Option<PathBuf> {
    Some(home_directory()?.join(CLAUDE_CREDENTIALS_RELATIVE_PATH))
}

/// What Claude Code keeps in its credentials file.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ClaudeCredentials {
    #[serde(default, deserialize_with = "lenient::object")]
    claude_ai_oauth: Option<ClaudeOauth>,
}

/// The stored OAuth login. Holds a secret, so it has no `Debug`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClaudeOauth {
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    access_token: Option<String>,
    /// Milliseconds since the Unix epoch.
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    expires_at: Option<u64>,
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    subscription_type: Option<String>,
}

/// Offline fallback: just the subscription tier from the local credentials, with
/// the precise numbers left `None`.
pub(super) fn claude_tier_label_usage() -> Option<Usage> {
    let credentials: ClaudeCredentials = read_sign_in(claude_credentials_path()).ok()?;
    let tier = credentials.claude_ai_oauth?.subscription_type?;

    Some(Usage {
        used_percentage: None,
        label: plan_label(CLAUDE_PLAN, Some(&tier)),
        resets_at: None,
        source: local_source(CLAUDE_CREDENTIALS_RELATIVE_PATH),
    })
}

// ---------------------------------------------------------------------------
// Live account usage - every rate-limit window claude.ai / `claude /usage` shows,
// read from the OAuth endpoint using the local Claude Code token. We enumerate
// whatever windows the response carries rather than hardcoding a fixed few.
// ---------------------------------------------------------------------------

/// The claude.ai API Claude Code reads its account state from.
pub(crate) const CLAUDE_API: &str = "https://api.anthropic.com/api";
/// Where the OAuth-authenticated endpoints live under [`CLAUDE_API`].
const CLAUDE_OAUTH_PATH: &str = "/oauth";
/// The `User-Agent` the usage endpoint expects: any other one lands in an
/// aggressively rate-limited bucket.
const CLAUDE_USAGE_USER_AGENT: &str = "claude-code/1.0.128";

/// The undocumented endpoint Claude Code's `/usage` reads.
pub(crate) fn claude_usage_url() -> String {
    format!("{CLAUDE_API}{CLAUDE_OAUTH_PATH}/usage")
}

/// Claude Code's stored OAuth login, while its token has not expired - a
/// request on a token already known to be stale is wasted.
fn live_claude_oauth() -> Result<ClaudeOauth, NoReadingReason> {
    let credentials: ClaudeCredentials = read_sign_in(claude_credentials_path())?;
    let oauth = credentials
        .claude_ai_oauth
        .ok_or(NoReadingReason::SignedOut)?;
    let has_expired = oauth
        .expires_at
        .is_some_and(|expires_at| expires_at <= now_milliseconds());
    if has_expired {
        return Err(NoReadingReason::SignInExpired);
    }

    Ok(oauth)
}

/// Claude Code's OAuth access token, while it is still live.
pub(crate) fn claude_access_token() -> Option<String> {
    live_claude_oauth().ok()?.access_token
}

pub(super) fn fetch_claude_account_usage() -> Result<AccountUsage, NoReadingReason> {
    let oauth = live_claude_oauth()?;
    let token = sign_in_field(oauth.access_token)?;
    let token = HeaderToken::try_from(token).map_err(|_| RequestFailure::Rejected)?;

    let plan = plan_label(CLAUDE_PLAN, oauth.subscription_type.as_deref());

    let body = read_claude_usage_endpoint(&ClaudeUsageRead {
        url: &claude_usage_url(),
        token: &token,
        organization: None,
    })?;
    let response: ClaudeUsage = parse_usage_body(&body)?;

    let windows = collect_windows(&response);
    // A body that carries no windows isn't a usage response.
    if windows.is_empty() {
        return Err(NoReadingReason::Unreachable);
    }

    let credits = credits_state(&response);
    let is_credits_on = credits.is_some_and(|state| state != CreditsState::Off);
    let credit_balance = is_credits_on
        .then(|| claude_credit_balance(&token))
        .flatten();

    Ok(AccountUsage {
        windows,
        plan,
        source: CLAUDE_OAUTH_SOURCE.to_string(),
        account: Some(BillingAccount::Anthropic),
        credits,
        credit_balance,
        uncapped_spend: uncapped_credits_spend(&response),
        boost: ClaudeProfile::read().as_ref().and_then(usage_boost),
    })
}

/// Claude Code's profile, `~/.claude.json`, which records the signed-in account's
/// organization.
const CLAUDE_PROFILE_RELATIVE_PATH: &str = ".claude.json";

/// The installed Claude Code's version, digits and dots only, so it is safe to
/// name in a `User-Agent`.
#[derive(Deserialize)]
#[serde(try_from = "String")]
pub(crate) struct CliVersion(String);

impl CliVersion {
    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for CliVersion {
    type Error = Refusal;

    fn try_from(version: String) -> Result<Self, Refusal> {
        if version.is_empty() {
            return Err(Refusal::Empty);
        }
        let is_version = version
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte == b'.');
        if is_version {
            Ok(Self(version))
        } else {
            Err(Refusal::ForbiddenCharacter)
        }
    }
}

/// Claude Code's profile, parsed once. The file also carries every project's
/// history and grows large, so a caller needing several fields reads it once
/// and asks this rather than re-reading per field.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClaudeProfile {
    #[serde(default, deserialize_with = "lenient::object")]
    oauth_account: Option<OauthAccount>,
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    last_release_notes_seen: Option<CliVersion>,
    #[serde(default, deserialize_with = "lenient::object")]
    cached_feature_flags: Option<CachedFlags>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OauthAccount {
    #[serde(default, deserialize_with = "lenient::known_or_none")]
    organization_uuid: Option<HeaderToken>,
}

impl ClaudeProfile {
    /// The profile on disk, or `None` when Claude Code has not written one.
    pub(crate) fn read() -> Option<Self> {
        read_json(&home_directory()?.join(CLAUDE_PROFILE_RELATIVE_PATH))
            .map(|json| lenient::object_or_default(&json))
    }

    /// The signed-in Claude account's organization uuid.
    pub(crate) fn organization(&self) -> Option<&HeaderToken> {
        self.oauth_account.as_ref()?.organization_uuid.as_ref()
    }

    /// The installed Claude Code's version, as the profile last recorded it (the
    /// release notes it last showed, which it shows on every update).
    pub(crate) fn cli_version(&self) -> Option<&CliVersion> {
        self.last_release_notes_seen.as_ref()
    }
}

/// The organization's prepaid usage-credits balance, from the endpoint Claude
/// Code's `/usage-credits` reads. Only asked for while credits are on.
fn claude_credit_balance(token: &HeaderToken) -> Option<CreditBalance> {
    let profile = ClaudeProfile::read()?;
    let organization = profile.organization()?;
    let url = format!(
        "{CLAUDE_API}{CLAUDE_OAUTH_PATH}/organizations/{}/prepaid/credits",
        organization.as_str()
    );
    let body = read_claude_usage_endpoint(&ClaudeUsageRead {
        url: &url,
        token,
        organization: Some(organization),
    })
    .ok()?;
    let response: PrepaidCredits = parse_usage_body(&body).ok()?;
    credit_balance(&response)
}

/// A human label for a named window, sentence-cased from its `snake_case` key
/// (`seven_day` → "Seven day") - the fallback the frontend shows for a window
/// whose kind it gives no product name.
pub(super) fn humanize_key(key: &str) -> String {
    let mut label = key.replace('_', " ");
    if let Some(first) = label.get_mut(0..1) {
        first.make_ascii_uppercase();
    }
    label
}

/// The beta flag every claude.ai OAuth endpoint requires.
const CLAUDE_OAUTH_BETA: &str = "oauth-2025-04-20";

/// One request to a claude.ai OAuth endpoint, made the way Claude Code makes it:
/// the bearer token, the `User-Agent` that endpoint expects, and - for an
/// organization-scoped endpoint - the organization uuid it is addressed to. A
/// `json_body` turns it into a POST.
pub(crate) struct ClaudeOauthRequest<'request> {
    pub(crate) url: &'request str,
    pub(crate) token: &'request HeaderToken,
    pub(crate) user_agent: &'request str,
    pub(crate) organization: Option<&'request HeaderToken>,
    pub(crate) json_body: Option<&'request str>,
    pub(crate) timeout_seconds: u32,
}

/// Call a claude.ai OAuth endpoint via `curl`. The token and organization uuid
/// are interpolated into quoted config directives, which is why both arrive as
/// a [`HeaderToken`].
pub(crate) fn curl_claude_oauth(request: &ClaudeOauthRequest) -> Result<String, RequestFailure> {
    let ClaudeOauthRequest {
        url,
        token,
        user_agent,
        organization,
        json_body,
        timeout_seconds,
    } = *request;

    let authorization = format!("Bearer {}", token.as_str());
    let mut headers = vec![
        (AUTHORIZATION_HEADER, authorization.as_str()),
        ("anthropic-beta", CLAUDE_OAUTH_BETA),
        (USER_AGENT_HEADER, user_agent),
        ("Content-Type", "application/json"),
    ];
    if let Some(organization) = organization {
        headers.push(("x-organization-uuid", organization.as_str()));
    }
    curl_json(&CurlRequest {
        url,
        timeout_seconds,
        headers: &headers,
        json_body,
    })
}

/// One read of a claude.ai usage endpoint, as Claude Code's `/usage` makes it.
struct ClaudeUsageRead<'request> {
    url: &'request str,
    token: &'request HeaderToken,
    organization: Option<&'request HeaderToken>,
}

fn read_claude_usage_endpoint(read: &ClaudeUsageRead) -> Result<String, RequestFailure> {
    curl_claude_oauth(&ClaudeOauthRequest {
        url: read.url,
        token: read.token,
        user_agent: CLAUDE_USAGE_USER_AGENT,
        organization: read.organization,
        json_body: None,
        timeout_seconds: USAGE_REQUEST_TIMEOUT_SECONDS,
    })
}
