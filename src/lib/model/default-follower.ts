// Which running sessions a change to the default models moves (pure but for the
// memory of what each session's default last was; the shell applies them).

import { startingModelChoice } from "@/lib/model/agent-model-scope";
import type { AgentSession, ModelChoice } from "@/lib/types/agent";
import type { Prefs } from "@/lib/types/settings";

/** A tracker to call whenever the sessions or prefs change. It returns the
 *  switches for the sessions whose default changed since the last call - a
 *  session seen for the first time already launched on its own, and a cleared
 *  default leaves it running what it has. A closed session is forgotten, so
 *  the memory holds only the sessions still open. */
export function createDefaultFollower() {
  const seenBySession = new Map<string, string>();

  return ({ sessions, prefs }: { sessions: AgentSession[]; prefs: Prefs }) => {
    const switches: {
      session: AgentSession;
      choice: ModelChoice;
    }[] = [];
    for (const session of sessions) {
      const choice = startingModelChoice({
        explicit: undefined,
        prefs,
        project: session.project,
        agent: session.agent.id
      });
      const current = JSON.stringify([choice?.model, choice?.effort]);
      const previous = seenBySession.get(session.id);
      seenBySession.set(session.id, current);

      const isChanged = previous !== undefined && previous !== current;
      if (isChanged && choice !== undefined) {
        switches.push({
          session,
          choice
        });
      }
    }

    const openIds = new Set(sessions.map(session => session.id));
    for (const id of seenBySession.keys()) {
      if (!openIds.has(id)) {
        seenBySession.delete(id);
      }
    }

    return switches;
  };
}
