// An agent whose subagent spawn usage pacing refused may end its turn over
// it, taking the refusal for "wait until there is usage again" - and then it
// sits idle with nothing to wake it, since pacing never paused it. Once such
// a turn ends, the agent is told to carry on by itself, once per turn.

import { SvelteMap } from "svelte/reactivity";

import { submitPastedPrompt } from "@/lib/agent/submit-prompt";
import { Command, sendMessage } from "@/lib/ipc/messaging";
import { registerSessionState, SessionStateKey } from "@/lib/session/lifecycle/session-scope";
import type { AgentSession } from "@/lib/types/agent";
import { afterDelay } from "@/lib/util/async/delay";

const CARRY_ON_REQUEST =
  "PADE usage pacing only kept new subagents from starting - the usage limit is not close. Carry on with the work yourself, in this session, without subagents";

/** When each session's current or last turn began. */
const turnStartedAt = new SvelteMap<string, number>();
/** The turn each session was last looked at for a refusal, by its start. */
const checkedTurn = new SvelteMap<string, number>();

registerSessionState({
  key: SessionStateKey.enum.spawnRefusal,
  state: {
    forget(id) {
      turnStartedAt.delete(id);
      checkedTurn.delete(id);
    }
  }
});

async function spawnRefusedAt(conversationId: string) {
  try {
    return await sendMessage(Command.AGENT_PACING_SPAWN_REFUSED, { conversationId });
  } catch (error) {
    console.warn("pade: could not read whether pacing refused a subagent", error);
    return null;
  }
}

/** A turn that just ended: when it began, unless it was already looked at. */
function endedTurn({ id, isWorking, now }: { id: string; isWorking: boolean; now: number }) {
  const startedAt = turnStartedAt.get(id);
  if (isWorking) {
    const isNewTurn = startedAt === undefined || checkedTurn.get(id) === startedAt;
    if (isNewTurn) {
      turnStartedAt.set(id, now);
    }

    return null;
  }

  const isUnchecked = startedAt !== undefined && checkedTurn.get(id) !== startedAt;
  if (!isUnchecked) {
    return null;
  }

  checkedTurn.set(id, startedAt);
  return startedAt;
}

/** Tell each session whose turn just ended after pacing refused one of its
 *  subagents to carry on by itself - not one pacing paused, which it picks
 *  up on its own. The sessions are handled at once: a request waits for its
 *  composer to be free, and one being typed in must not hold up the rest. */
export async function carryOnAfterSpawnRefusals({
  sessions,
  isWorking,
  isPaused
}: {
  sessions: readonly Pick<AgentSession, "id" | "conversationId">[];
  isWorking: (id: string) => boolean;
  isPaused: (id: string) => boolean;
}) {
  const now = Date.now();
  await Promise.all(
    sessions.map(async session => {
      const startedAt = endedTurn({
        id: session.id,
        isWorking: isWorking(session.id),
        now
      });
      const conversationId = session.conversationId;
      const isWorthReading = startedAt !== null && conversationId !== undefined && !isPaused(session.id);
      if (!isWorthReading) {
        return;
      }

      const refusedAt = await spawnRefusedAt(conversationId);
      const isRefusedThisTurn = refusedAt !== null && refusedAt >= startedAt;
      if (isRefusedThisTurn) {
        await submitPastedPrompt({
          id: session.id,
          text: CARRY_ON_REQUEST,
          wait: afterDelay
        });
      }
    })
  );
}
