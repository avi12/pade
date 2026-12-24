// A working session's measured load: what it and its subagents spent over the
// last few minutes, read by the backend from the agent's own transcripts and
// split by `burn-split`. An agent that keeps none, a session with no
// reply in the window, or a read that fails measures nothing (null), and usage
// pacing estimates that session's load instead.

import { Command, sendMessage } from "@/lib/ipc/messaging";
import type { AgentSession } from "@/lib/types/agent";
import { MEASURED_BURN_WINDOW_MS, splitBurn } from "@/lib/usage/pacing/session-control/load/burn-split";

/** The session's subagents that wrote to their transcripts since `since`
 *  (epoch ms), each with when it last did - empty for an agent that keeps no
 *  transcripts. Never rejects: a failed read finds none. */
export async function subagentsWrittenSince({ session, since }: { session: AgentSession; since: number }) {
  try {
    const usage = await sendMessage(Command.SESSION_TOKEN_USAGE, {
      command: session.agent.command,
      conversationId: session.conversationId,
      since
    });
    return usage.subagents
      .filter(subagent => subagent.writtenAt >= since)
      .map(({ id, description, writtenAt }) => ({
        id,
        description,
        writtenAt
      }));
  } catch (error) {
    console.warn("pade: could not read the session's subagent activity", error);
    return [];
  }
}

/** The session's measured burn, or null when nothing was measured. Never
 *  rejects: a failed read is a missing measurement. */
export async function measuredBurn({ session, now }: { session: AgentSession; now: number }) {
  try {
    const usage = await sendMessage(Command.SESSION_TOKEN_USAGE, {
      command: session.agent.command,
      conversationId: session.conversationId,
      since: now - MEASURED_BURN_WINDOW_MS
    });
    return splitBurn({
      usage,
      now
    });
  } catch (error) {
    console.warn("pade: could not measure the session's token burn, estimating it instead", error);
    return null;
  }
}
