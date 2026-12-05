//! When the primary calendar is busy, from `freeBusy.query`: start and end
//! times, which is all the request can answer.
//! <https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query>

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::calendar::client::Client;
use crate::calendar::grant::Grant;
use crate::calendar::oauth::access_token;
use crate::calendar::web::{accepted, ApiError, CalendarProblem, Json, Web};
use crate::pacing::reset_time::usage_reset_time;
use crate::presence::busy::{BusyInterval, BusyTimes};
use crate::usage::window_time::unix_seconds_to_iso8601;
use crate::util::duration_from_milliseconds;

const FREE_BUSY_URL: &str = "https://www.googleapis.com/calendar/v3/freeBusy";
/// How far back the read starts, so an event under way keeps its real start -
/// pacing spreads work by an event's whole length.
const LOOK_BEHIND: Duration = Duration::from_hours(24);
/// Past any weekly reset, which is as far as the prediction looks.
const LOOK_AHEAD: Duration = Duration::from_hours(8 * 24);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    time_min: Rfc3339,
    time_max: Rfc3339,
    items: [Item; 1],
}

#[derive(Serialize)]
struct Item {
    id: CalendarId,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum CalendarId {
    Primary,
}

/// A moment as the request states it, in UTC.
#[derive(Serialize)]
struct Rfc3339(String);

impl From<Duration> for Rfc3339 {
    fn from(time: Duration) -> Self {
        let seconds = i64::try_from(time.as_secs()).unwrap_or(i64::MAX);
        Self(unix_seconds_to_iso8601(seconds))
    }
}

/// An RFC 3339 time as Google writes it, since the Unix epoch.
#[derive(Deserialize)]
#[serde(try_from = "String")]
struct Timestamp(Duration);

impl TryFrom<String> for Timestamp {
    type Error = &'static str;

    fn try_from(stamp: String) -> Result<Self, Self::Error> {
        usage_reset_time(Some(&stamp))
            .and_then(|time| duration_from_milliseconds(time.get()).ok())
            .map(Self)
            .ok_or("not a time")
    }
}

#[derive(Deserialize)]
struct Answer {
    calendars: Calendars,
}

/// Only the calendar that was asked about.
#[derive(Deserialize)]
struct Calendars {
    primary: Calendar,
}

#[derive(Deserialize)]
struct Calendar {
    #[serde(default)]
    busy: Vec<Period>,
    #[serde(default)]
    errors: Vec<ApiError>,
}

#[derive(Deserialize)]
struct Period {
    start: Timestamp,
    end: Timestamp,
}

fn busy_times(body: &str) -> Result<BusyTimes, CalendarProblem> {
    let answer: Answer = serde_json::from_str(body).map_err(|_| CalendarProblem::Failed)?;
    let Calendar { busy, errors } = answer.calendars.primary;
    if errors.iter().any(ApiError::is_rate_limit) {
        return Err(CalendarProblem::RateLimited);
    }
    if !errors.is_empty() {
        return Err(CalendarProblem::Refused);
    }

    Ok(BusyTimes::new(
        busy.into_iter()
            .map(|period| BusyInterval {
                start: period.start.0,
                end: period.end.0,
            })
            .collect(),
    ))
}

/// The primary calendar's busy times from a day back to past any weekly reset.
pub(super) fn read_busy(
    web: &impl Web,
    client: &Client,
    grant: &Grant,
    now: Duration,
) -> Result<BusyTimes, CalendarProblem> {
    let token = access_token(web, client, grant)?;
    let request = Json::encode(&Request {
        time_min: Rfc3339::from(now.saturating_sub(LOOK_BEHIND)),
        time_max: Rfc3339::from(now.saturating_add(LOOK_AHEAD)),
        items: [Item {
            id: CalendarId::Primary,
        }],
    })?;
    let body = accepted(web.post_json(FREE_BUSY_URL, &token, &request))?;
    busy_times(&body)
}
