//! What each source of the moment says, in the order `forecast` documents.

use std::time::Duration;

use user_presence::UserActivity;

use crate::presence::clock::Moment;
use crate::presence::forecast::{first_opinion, Opinion};
use crate::presence::tracker::Tracker;

impl Tracker {
    fn away(&self, now: Duration) -> Opinion {
        let lasted = self
            .away_since
            .map_or(Duration::ZERO, |since| now.saturating_sub(since));
        Opinion::away_for(lasted)
    }

    /// The checks Windows Update makes before it takes the PC to be free: a
    /// locked PC is away whatever else holds.
    fn update_checks(&self, now: Duration) -> Option<Opinion> {
        if self.is_locked {
            return Some(self.away(now));
        }
        if self.distrust().is_some() {
            return None;
        }
        if self.has_activity_signs {
            return Some(Opinion::Here);
        }

        let machine = self.machine_activity.filter(|_| self.is_machine_proven)?;
        let is_present = machine == UserActivity::Present;
        Some(if is_present {
            Opinion::Here
        } else {
            self.away(now)
        })
    }

    fn pade_use(&self) -> Option<Opinion> {
        self.is_here_in_event.then_some(Opinion::Here)
    }

    fn session_presence(&self, now: Duration) -> Option<Opinion> {
        let is_trusted = self.distrust().is_none();
        is_trusted.then(|| {
            if self.is_present() {
                Opinion::Here
            } else {
                self.away(now)
            }
        })
    }

    /// What the sources of the moment say, in their order.
    pub(super) fn live(&self, now: Duration) -> Option<Opinion> {
        first_opinion([
            self.update_checks(now),
            self.pade_use(),
            self.session_presence(now),
        ])
    }

    /// An absence is timed from when the moment first said away, so one that
    /// follows a call or a video starts from nothing.
    pub(super) fn time_absence(&mut self, now: Moment) {
        let is_away = matches!(self.live(now.wall), Some(Opinion::Away(_)));
        if is_away {
            self.away_since.get_or_insert(now.wall);
        } else {
            self.away_since = None;
        }
    }
}
