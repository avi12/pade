// Typing a change request an editor sent through the IDE bridge into the
// session it names - as if typed in PADE, in turn with everything else PADE
// types there (submit-prompt holds the session's input), and never over what
// the user is typing there.

import { submitPastedPrompt } from "@/lib/agent/submit-prompt";
import type { AgentSession } from "@/lib/types/agent";
import { IdeBridgeDelivery } from "@/lib/types/editor";
import type { IdeBridgeSubmit } from "@/lib/types/editor";
import { afterDelay } from "@/lib/util/async/delay";

/** How long a request waits, from its arrival, for the user to finish what
 *  they are typing in the session and for what is typed there before it. The
 *  app tells the editor it was not delivered after 30 s, so the text must never
 *  be typed after that. */
const COMPOSER_WAIT_MS = 20_000;

/** What a request is routed by. */
type RoutableSession = Pick<AgentSession, "id" | "conversationId">;

/** The session a request names: by its id, else - when a restart re-keyed
 *  that id - by the conversation it was published with. */
function sessionOf({ sessions, submit }: { sessions: readonly RoutableSession[]; submit: IdeBridgeSubmit }) {
  const byId = sessions.find(session => session.id === submit.sessionId);
  if (byId || submit.conversationId === null) {
    return byId;
  }

  return sessions.find(session => session.conversationId === submit.conversationId);
}

/** Type `submit` into the session it names among `sessions`, in its turn, and
 *  say how that ended. */
export async function deliverIdeBridgeSubmit({
  sessions,
  submit,
  receivedAt
}: {
  sessions: readonly RoutableSession[];
  submit: IdeBridgeSubmit;
  receivedAt: number;
}) {
  const session = sessionOf({
    sessions,
    submit
  });
  if (!session) {
    return IdeBridgeDelivery.enum.sessionGone;
  }

  const deadline = receivedAt + COMPOSER_WAIT_MS;
  try {
    await submitPastedPrompt({
      id: session.id,
      text: submit.text,
      wait: afterDelay,
      isStale: () => Date.now() >= deadline
    });
    return IdeBridgeDelivery.enum.delivered;
  } catch (error) {
    console.warn("pade: could not type an editor's change request", error);
    return IdeBridgeDelivery.enum.notDelivered;
  }
}
