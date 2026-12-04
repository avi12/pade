// What pacing types into a session it stopped, once the pause is over. A bare
// "continue" leaves the agent believing the user interrupted it - Claude
// reports a stop-all as "stopped by the user" - so it asks before restarting
// the subagents the stop killed, and the work waits on a question nobody
// meant to raise. The request says who paused it, that the pause is over,
// and that each stopped subagent's task is to be restarted, unasked.

/** A subagent the terminal stop ended, as its transcript names it. */
export interface StoppedSubagent {
  id: string;
  description: string | null;
}

const PAUSE_LIFTED = "PADE's pacing pause is over; the user didn't interrupt you.";
const CARRY_ON = "Carry on without asking.";
const SUBAGENTS_RESTART = "Start new ones to finish their tasks.";

function quoted(description: string) {
  return `"${description}"`;
}

/** The sentence naming the subagents the stop ended - every one by its task
 *  when the transcripts named them all. */
function stoppedSubagentsSentence(subagents: readonly StoppedSubagent[]) {
  const descriptions = subagents.flatMap(subagent => (subagent.description === null ? [] : [subagent.description]));
  const isEveryOneNamed = descriptions.length === subagents.length && descriptions.length > 0;
  if (isEveryOneNamed) {
    return `It stopped these subagents: ${descriptions.map(quoted).join(", ")}.`;
  }

  return "It stopped your subagents.";
}

/** The request that picks a paused session back up. `hasStoppedSubagents`
 *  covers a stop-all whose subagents no transcript named. */
export function resumeRequest({
  subagents,
  hasStoppedSubagents
}: {
  subagents: readonly StoppedSubagent[];
  hasStoppedSubagents: boolean;
}) {
  const isAnySubagentStopped = hasStoppedSubagents || subagents.length > 0;
  if (!isAnySubagentStopped) {
    return `${PAUSE_LIFTED} ${CARRY_ON}`;
  }

  return [PAUSE_LIFTED, stoppedSubagentsSentence(subagents), SUBAGENTS_RESTART, CARRY_ON].join(" ");
}

/** What pacing types into a session whose hook can't hold its sub agents. */
export function pauseRequest(until: string) {
  return `PADE pacing: pause your subagents until ${until}, without stopping them, and start nothing new.`;
}
