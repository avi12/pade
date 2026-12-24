//! The Google side against a fake web: no request leaves the machine.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use crate::calendar::auth::client::Client;
use crate::calendar::auth::grant::Grant;
use crate::calendar::auth::loopback::{Loopback, WaitError};
use crate::calendar::auth::oauth::{access_token, exchange_code, revoke, Attempt};
use crate::calendar::auth::redirect::RedirectUri;
use crate::calendar::auth::secret::{
    AccessToken, AuthorizationCode, ClientId, ClientSecret, Expose, RefreshToken, SignInState,
};
use crate::calendar::read::event_link::{read_event_link, EventLink};
use crate::calendar::read::free_busy::read_busy;
use crate::calendar::read::profile::{read_profile, Profile};
use crate::calendar::read::schedule::keeps_busy_times;
use crate::calendar::web::{CalendarProblem, Form, Json, Reply, Unreachable, Web};
use crate::presence::busy::{BusyInterval, BusyTimes};

const NOW: Duration = Duration::from_hours(499_020);
const WAIT: Duration = Duration::from_secs(10);
const PORT: u16 = 5000;
const SUCCESS: u16 = 200;
const BAD_REQUEST: u16 = 400;
const UNAUTHORIZED: u16 = 401;
const FORBIDDEN: u16 = 403;
const TOO_MANY_REQUESTS: u16 = 429;
const SERVICE_UNAVAILABLE: u16 = 503;
/// 13:00 UTC on the day of `NOW`.
const FIRST_BUSY_START: Duration = Duration::from_hours(499_021);
const EVENT_LENGTH: Duration = Duration::from_hours(1);
const BETWEEN_EVENT_STARTS: Duration = Duration::from_hours(2);
const TOKEN: &str = r#"{"access_token":"an-access-token","expires_in":3599}"#;
const EXCHANGED: &str = r#"{"access_token":"an-access-token","refresh_token":"a-refresh-token"}"#;

/// Answers in order, and remembers what was asked.
#[derive(Default)]
struct Fake {
    replies: RefCell<VecDeque<Result<Reply, Unreachable>>>,
    asked: RefCell<Vec<String>>,
    /// What the picture address answers with.
    image: RefCell<Option<Vec<u8>>>,
}

impl Fake {
    fn answering(replies: &[(u16, &str)]) -> Self {
        let fake = Self::default();
        fake.replies
            .borrow_mut()
            .extend(replies.iter().map(|(status, body)| {
                Ok(Reply {
                    status: *status,
                    body: String::from(*body),
                })
            }));
        fake
    }

    fn next(&self, asked: String) -> Result<Reply, Unreachable> {
        self.asked.borrow_mut().push(asked);
        self.replies
            .borrow_mut()
            .pop_front()
            .unwrap_or(Err(Unreachable))
    }

    fn asked(&self) -> String {
        self.asked.borrow().join("\n")
    }
}

impl Web for Fake {
    fn post_form(&self, url: &str, form: &Form) -> Result<Reply, Unreachable> {
        self.next(format!("{url} {}", form.expose()))
    }

    fn post_json(
        &self,
        url: &str,
        bearer: &AccessToken,
        json: &Json,
    ) -> Result<Reply, Unreachable> {
        self.next(format!("{url} {} {}", bearer.expose(), json.expose()))
    }

    fn get_json(&self, url: &str, bearer: &AccessToken) -> Result<Reply, Unreachable> {
        self.next(format!("{url} {}", bearer.expose()))
    }

    fn get_image(&self, url: &str) -> Option<Vec<u8>> {
        self.asked.borrow_mut().push(url.to_owned());
        self.image.borrow().clone()
    }
}

fn client() -> Client {
    Client {
        client_id: ClientId::try_from(String::from("an-id")).expect("an id"),
        client_secret: ClientSecret::try_from(String::from("a-secret")).expect("a secret"),
    }
}

fn grant() -> Grant {
    Grant {
        refresh_token: RefreshToken::try_from(String::from("a-refresh-token")).expect("a token"),
    }
}

fn ours() -> SignInState {
    SignInState::try_from(String::from("ours")).expect("a state")
}

fn busy_of(web: &Fake) -> Result<BusyTimes, CalendarProblem> {
    let token = access_token(web, &client(), &grant())?;
    read_busy(web, &token, NOW)
}

fn profile_of(web: &Fake) -> Option<Profile> {
    let token = access_token(web, &client(), &grant()).ok()?;
    read_profile(web, &token)
}

fn problem_of(replies: &[(u16, &str)]) -> Option<CalendarProblem> {
    busy_of(&Fake::answering(replies)).err()
}

#[test]
fn the_code_is_exchanged_with_its_verifier_for_a_refresh_token() {
    let web = Fake::answering(&[(SUCCESS, EXCHANGED)]);
    let attempt = Attempt::new().expect("an attempt");
    let granted = exchange_code(
        &web,
        &client(),
        &AuthorizationCode::try_from(String::from("a-code")).expect("a code"),
        &attempt,
        &RedirectUri::on_port(PORT),
    )
    .expect("a grant");
    assert_eq!(granted.refresh_token.expose(), "a-refresh-token");
    let asked = web.asked();
    assert!(asked.starts_with("https://oauth2.googleapis.com/token "));
    assert!(asked.contains("code=a-code&code_verifier="));
    assert!(asked.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A5000"));
    assert!(asked.contains("grant_type=authorization_code"));
}

#[test]
fn the_sign_in_address_asks_for_busy_times_and_the_profile_with_a_hashed_challenge() {
    let attempt = Attempt::new().expect("an attempt");
    let url = attempt
        .authorization_url(&client(), &RedirectUri::on_port(PORT))
        .expect("an address");
    assert!(url.starts_with(
        "https://accounts.google.com/o/oauth2/v2/auth?access_type=offline&client_id=an-id&"
    ));
    assert!(url.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A5000"));
    assert!(url.contains(
        "scope=openid%20profile%20https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcalendar.freebusy%20https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcalendar.events.readonly&"
    ));
    assert!(url.contains("access_type=offline"));
    assert!(url.contains("prompt=consent"));
    assert!(url.contains("code_challenge_method=S256"));
    assert!(url.ends_with(&format!("state={}", attempt.state.expose())));
    let another = Attempt::new().expect("an attempt");
    assert_ne!(attempt.state.expose(), another.state.expose());
}

#[test]
fn busy_times_are_read_with_a_refreshed_token() {
    let body = r#"{"calendars":{"primary":{"busy":[
        {"start":"2026-12-05T13:00:00Z","end":"2026-12-05T14:00:00Z"},
        {"start":"2026-12-05T17:00:00+02:00","end":"2026-12-05T18:00:00+02:00"}]}}}"#;
    let web = Fake::answering(&[(SUCCESS, TOKEN), (SUCCESS, body)]);
    let busy = busy_of(&web).expect("busy times");

    let event = |start: Duration| BusyInterval {
        start,
        end: start + EVENT_LENGTH,
    };
    let expected = vec![
        event(FIRST_BUSY_START),
        event(FIRST_BUSY_START + BETWEEN_EVENT_STARTS),
    ];
    assert_eq!(busy, BusyTimes::new(expected));
    let asked = web.asked();
    assert!(asked.contains("client_id=an-id&client_secret=a-secret&grant_type=refresh_token"));
    assert!(asked.contains("freeBusy an-access-token "));
    assert!(asked.contains(r#""items":[{"id":"primary"}]"#));
    assert!(asked.contains(r#""timeMin":"2026-12-04T12:00:00Z""#));
    assert!(asked.contains(r#""timeMax":"2026-12-13T12:00:00Z""#));
}

#[test]
fn each_failed_answer_says_what_is_wrong() {
    let ended = r#"{"error":"invalid_grant","error_description":"Token has been revoked"}"#;
    let limited = r#"{"error":{"code":403,"errors":[{"reason":"userRateLimitExceeded"}]}}"#;
    let forbidden = r#"{"error":{"code":403,"errors":[{"reason":"forbidden"}]}}"#;
    let calendar_error = r#"{"calendars":{"primary":{"errors":[{"reason":"notFound"}]}}}"#;
    let cases: [(&[(u16, &str)], CalendarProblem); 8] = [
        (&[], CalendarProblem::Offline),
        (&[(BAD_REQUEST, ended)], CalendarProblem::Expired),
        (
            &[(SUCCESS, TOKEN), (UNAUTHORIZED, "{}")],
            CalendarProblem::Expired,
        ),
        (
            &[(SUCCESS, TOKEN), (TOO_MANY_REQUESTS, "")],
            CalendarProblem::RateLimited,
        ),
        (
            &[(SUCCESS, TOKEN), (FORBIDDEN, limited)],
            CalendarProblem::RateLimited,
        ),
        (
            &[(SUCCESS, TOKEN), (FORBIDDEN, forbidden)],
            CalendarProblem::Refused,
        ),
        (
            &[(SUCCESS, TOKEN), (SERVICE_UNAVAILABLE, "")],
            CalendarProblem::Failed,
        ),
        (
            &[(SUCCESS, TOKEN), (SUCCESS, calendar_error)],
            CalendarProblem::Refused,
        ),
    ];
    for (replies, expected) in cases {
        assert_eq!(problem_of(replies), Some(expected), "{replies:?}");
    }
}

#[test]
fn revoking_succeeds_once_google_no_longer_knows_the_grant() {
    let web = Fake::answering(&[(SUCCESS, "{}")]);
    assert!(revoke(&web, &grant()));
    assert_eq!(
        web.asked(),
        "https://oauth2.googleapis.com/revoke token=a-refresh-token"
    );
    let gone = r#"{"error":"invalid_token"}"#;
    assert!(revoke(&Fake::answering(&[(BAD_REQUEST, gone)]), &grant()));
    assert!(!revoke(&Fake::default(), &grant()));
}

#[test]
fn only_a_rate_limit_keeps_the_busy_times_already_read() {
    assert!(keeps_busy_times(CalendarProblem::RateLimited));
    assert!(!keeps_busy_times(CalendarProblem::Offline));
}

/// Send one request line to the listener and read the status line back.
fn visit(redirect_uri: &str, target: &str) -> String {
    let address = redirect_uri.trim_start_matches("http://");
    let mut stream = TcpStream::connect(address).expect("a connection");
    write!(stream, "GET {target} HTTP/1.1\r\nHost: {address}\r\n\r\n").expect("sent");
    let mut answer = String::new();
    stream.read_to_string(&mut answer).expect("an answer");
    answer.lines().next().unwrap_or_default().to_string()
}

#[test]
fn only_the_redirect_with_this_sign_ins_state_hands_over_a_code() {
    let loopback = Loopback::bind().expect("a listener");
    let redirect_uri = loopback.redirect_uri();
    assert!(redirect_uri.expose().starts_with("http://127.0.0.1:"));
    let browser = std::thread::spawn(move || {
        (
            visit(redirect_uri.expose(), "/?code=forged&state=another"),
            visit(redirect_uri.expose(), "/?state=ours&code=4%2Fa-code"),
        )
    });
    let code = loopback
        .wait_for_code(&ours(), WAIT, &AtomicBool::new(false))
        .expect("a code");
    assert_eq!(code.expose(), "4/a-code");
    let (forged, real) = browser.join().expect("the browser");
    assert_eq!(forged, "HTTP/1.1 404 Not Found");
    assert_eq!(real, "HTTP/1.1 200 OK");
}

#[test]
fn the_wait_ends_when_declined_cancelled_or_out_of_time() {
    let loopback = Loopback::bind().expect("a listener");
    let redirect_uri = loopback.redirect_uri();
    let browser = std::thread::spawn(move || {
        visit(redirect_uri.expose(), "/?error=access_denied&state=ours")
    });
    let running = AtomicBool::new(false);
    let declined = loopback.wait_for_code(&ours(), WAIT, &running);
    assert_eq!(declined.err(), Some(WaitError::Declined));
    browser.join().expect("the browser");

    let cancelled = loopback.wait_for_code(&ours(), WAIT, &AtomicBool::new(true));
    assert_eq!(cancelled.err(), Some(WaitError::Cancelled));
    let timed_out = loopback.wait_for_code(&ours(), Duration::ZERO, &running);
    assert_eq!(timed_out.err(), Some(WaitError::TimedOut));
}

const USER_INFO: &str =
    r#"{"name":"Ada Lovelace","picture":"https://lh3.googleusercontent.com/a/ada=s96-c"}"#;
const JPEG_BYTES: [u8; 5] = [0xFF, 0xD8, 0xFF, 0xE0, 0x00];

#[test]
fn the_profile_is_the_full_name_and_the_picture_as_a_data_address() {
    let web = Fake::answering(&[(SUCCESS, TOKEN), (SUCCESS, USER_INFO)]);
    *web.image.borrow_mut() = Some(JPEG_BYTES.to_vec());
    let profile = profile_of(&web).expect("a profile");

    assert_eq!(
        profile,
        Profile {
            name: String::from("Ada Lovelace"),
            picture: Some(String::from("data:image/jpeg;base64,/9j/4AA=")),
        }
    );
    assert!(web
        .asked()
        .contains("https://openidconnect.googleapis.com/v1/userinfo an-access-token"));
}

#[test]
fn a_picture_that_is_no_image_leaves_the_name_alone() {
    let web = Fake::answering(&[(SUCCESS, TOKEN), (SUCCESS, USER_INFO)]);
    *web.image.borrow_mut() = Some(b"<html>".to_vec());
    let profile = profile_of(&web).expect("a profile");

    assert_eq!(profile.picture, None);
    assert_eq!(profile.name, "Ada Lovelace");
}

#[test]
fn a_grant_without_the_profile_scope_has_no_profile() {
    let web = Fake::answering(&[(SUCCESS, TOKEN), (FORBIDDEN, "{}")]);

    assert_eq!(profile_of(&web), None);
}

const EVENTS: &str = r#"{"items":[
    {"htmlLink":"https://www.google.com/calendar/event?eid=all-day"},
    {"htmlLink":"https://www.google.com/calendar/event?eid=other","start":{"dateTime":"2026-12-05T12:30:00Z"}},
    {"htmlLink":"https://www.google.com/calendar/event?eid=this","start":{"dateTime":"2026-12-05T13:00:00Z"}}]}"#;

#[test]
fn the_event_starting_with_the_stretch_is_the_one_linked() {
    let web = Fake::answering(&[(SUCCESS, TOKEN), (SUCCESS, EVENTS)]);
    let token = access_token(&web, &client(), &grant()).expect("a token");
    let stretch = BusyInterval {
        start: FIRST_BUSY_START,
        end: FIRST_BUSY_START + EVENT_LENGTH,
    };

    assert_eq!(
        read_event_link(&web, &token, stretch),
        Ok(Some(EventLink {
            start: FIRST_BUSY_START,
            address: String::from("https://www.google.com/calendar/event?eid=this"),
        }))
    );
    assert!(web.asked().contains("singleEvents=true"));
}

#[test]
fn a_grant_without_the_events_permission_links_no_event() {
    let web = Fake::answering(&[(SUCCESS, TOKEN), (FORBIDDEN, "{}")]);
    let token = access_token(&web, &client(), &grant()).expect("a token");
    let stretch = BusyInterval {
        start: FIRST_BUSY_START,
        end: FIRST_BUSY_START + EVENT_LENGTH,
    };

    assert_eq!(
        read_event_link(&web, &token, stretch),
        Err(CalendarProblem::Refused)
    );
}
