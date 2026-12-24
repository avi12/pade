//! The address of the event a busy stretch is, so the card can open it in the
//! browser. Only the address is kept: no title, guest or detail is stored.
//! <https://developers.google.com/workspace/calendar/api/v3/reference/events/list>

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::calendar::auth::secret::AccessToken;
use crate::calendar::read::free_busy::{Rfc3339, Timestamp};
use crate::calendar::web::{accepted, CalendarProblem, Form, Web};
use crate::presence::busy::BusyInterval;

const EVENTS_URL: &str = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const HTTPS_PREFIX: &str = "https://";
/// More than any one stretch holds in practice, so the stretch's own event is
/// among them.
/// The partial response: the address and the start, nothing else.
const EVENT_FIELDS: &str = "items(htmlLink,start/dateTime)";
const EVENTS_ASKED_FOR: &str = "10";

/// The event the card links to: the one starting where its busy stretch does.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::calendar) struct EventLink {
    pub(in crate::calendar) start: Duration,
    pub(in crate::calendar) address: String,
}

/// Each occurrence of a repeating event on its own.
#[derive(Serialize)]
enum SingleEvents {
    #[serde(rename = "true")]
    Expanded,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum OrderBy {
    StartTime,
}

/// Events overlapping a stretch, one per occurrence, in start order.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EventsQuery {
    time_min: Rfc3339,
    time_max: Rfc3339,
    single_events: SingleEvents,
    order_by: OrderBy,
    max_results: &'static str,
    /// Asks for nothing but what is used.
    fields: &'static str,
}

#[derive(Deserialize)]
struct Events {
    #[serde(default)]
    items: Vec<Event>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Event {
    html_link: Option<String>,
    /// Left out of the partial answer altogether for an all-day event.
    #[serde(default)]
    start: EventStart,
}

/// An all-day event has a `date` only, and is never busy time.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EventStart {
    date_time: Option<Timestamp>,
}

/// The address of the event starting at the stretch's start, else of the first
/// event inside it.
fn address_of(body: &str, stretch: BusyInterval) -> Option<EventLink> {
    let Events { items } = serde_json::from_str(body).ok()?;
    let addressed = |event: &Event| {
        event
            .html_link
            .as_deref()
            .is_some_and(|address| address.starts_with(HTTPS_PREFIX))
    };
    let starts_here = |event: &Event| {
        event
            .start
            .date_time
            .as_ref()
            .is_some_and(|start| start.0 == stretch.start)
    };
    let event = items
        .iter()
        .find(|event| addressed(event) && starts_here(event))
        .or_else(|| {
            items
                .iter()
                .find(|event| addressed(event) && event.start.date_time.is_some())
        })?;
    Some(EventLink {
        start: stretch.start,
        address: event.html_link.clone()?,
    })
}

/// The link for `stretch`: `Ok(None)` when no event of it has an address, the
/// problem when Google would not answer - a grant made before events were asked
/// for has no right to them, so the card falls back to the day.
pub(in crate::calendar) fn read_event_link(
    web: &impl Web,
    token: &AccessToken,
    stretch: BusyInterval,
) -> Result<Option<EventLink>, CalendarProblem> {
    let query = Form::encode(&EventsQuery {
        time_min: Rfc3339::from(stretch.start),
        time_max: Rfc3339::from(stretch.end),
        single_events: SingleEvents::Expanded,
        order_by: OrderBy::StartTime,
        max_results: EVENTS_ASKED_FOR,
        fields: EVENT_FIELDS,
    })?;
    let body = accepted(web.get_json(&format!("{EVENTS_URL}?{}", query.expose()), token))?;
    Ok(address_of(&body, stretch))
}
