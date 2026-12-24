//! The one pipeline behind every usage adapter that reads an agent CLI's own
//! `usage --json`: resolve the CLI, run it within a timeout, map a failure to
//! its reason and parse what it printed.

use crate::usage::readings::NoReadingReason;
use crate::usage::sign_in::parse_usage_body;
use serde::de::DeserializeOwned;
use std::time::Duration;

/// How one agent CLI prints its account usage, as data each adapter declares.
pub(super) struct CliUsage {
    /// The registry id of the agent whose CLI prints the usage.
    pub(super) agent_id: &'static str,
    /// The subcommand that prints the usage as one JSON object.
    pub(super) arguments: &'static [&'static str],
    /// How long the command may take before PADE gives up on it and kills it.
    pub(super) timeout: Duration,
    /// What the CLI prints when it can't answer, and what each means. Matched
    /// case-insensitively against whatever it printed; anything else is
    /// transient.
    pub(super) failures: &'static [(&'static str, NoReadingReason)],
}

impl CliUsage {
    /// Runs the CLI and parses its JSON answer. An agent that is not installed
    /// has no usage source; a run that hangs past the timeout is unreachable.
    pub(super) fn fetch<Body: DeserializeOwned + Default>(&self) -> Result<Body, NoReadingReason> {
        let executable = crate::agents::command_for_id(self.agent_id)
            .and_then(crate::agents::program)
            .ok_or(NoReadingReason::NoSource)?;
        let mut command = crate::util::command(executable);
        command.args(self.arguments);
        let run = crate::util::capture_within(command, self.timeout)
            .ok_or(NoReadingReason::Unreachable)?;
        if !run.is_success {
            return Err(self.failure(&format!("{}\n{}", run.stdout, run.stderr)));
        }
        parse_usage_body(&run.stdout)
    }

    /// Why the CLI failed, from what it printed.
    pub(super) fn failure(&self, output: &str) -> NoReadingReason {
        let output = output.to_lowercase();
        self.failures
            .iter()
            .find(|(marker, _)| output.contains(marker))
            .map_or(NoReadingReason::Unreachable, |(_, reason)| *reason)
    }
}
