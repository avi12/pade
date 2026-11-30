// Typing a change request an editor sent through the IDE bridge into the
// session it names - as if typed in PADE, one request at a time per session,
// and never over what the user is typing there.

import { submitPastedPrompt } from "@/lib/agent/submit-prompt";
import { whenComposerFree } from "@/lib/stores/session/composerDrafts.svelte";
import type { AgentSession } from "@/lib/types/agent";
import { IdeBridgeDelivery } from "@/lib/types/editor";
import type { IdeBridgeSubmit } from "@/lib/types/editor";
import { afterDelay } from "@/lib/util/async/delay";

/** How long a request waits, from its arrival, for the user to finish what
 *  they are typing in the session. The app tells the editor it was not
 *  delivered after 30 s, so the text must never be typed after that. */
const COMPOSER_WAIT_MS = 20_000;

/** What a request is routed by. */
type RoutableSession = Pick<AgentSession, "id" | "conversationId">;

/** The request typed last into each session, so the next one waits for it. */
const typing = new Map<string, Promise<IdeBridgeDelivery>>();

/** The session a request names: by its id, else - when a restart re-keyed
 *  that id - by the conversation it was published with. */
function sessionOf({ sessions, submit }: { sessions: readonly RoutableSession[]; submit: IdeBridgeSubmit }) {
  const byId = sessions.find(session => session.id === submit.sessionId);
  if (byId || submit.conversationId === null) {
    return byId;
  }

  return sessions.find(session => session.conversationId === submit.conversationId);
}

async function typeRequest({ id, text, deadline }: { id: string; text: string; deadline: number }) {
  function isTooLate() {
    return Date.now() >= deadline;
  }

  try {
    await whenComposerFree({
      id,
      async wait(milliseconds) {
        if (isTooLate()) {
          throw new Error("the session's composer stayed busy");
        }

        await afterDelay(milliseconds);
      }
    });

    if (isTooLate()) {
      throw new Error("the request waited too long behind another");
    }

    await submitPastedPrompt({
      id,
      text,
      wait: afterDelay
    });
    return IdeBridgeDelivery.enum.delivered;
  } catch (error) {
    console.warn("pade: could not type an editor's change request", error);
    return IdeBridgeDelivery.enum.notDelivered;
  }
}

async function typeAfter({
  previous,
  id,
  text,
  deadline
}: {
  previous: Promise<unknown> | undefined;
  id: string;
  text: string;
  deadline: number;
}) {
  await previous;
  return await typeRequest({
    id,
    text,
    deadline
  });
}

/** Type `submit` into the session it names among `sessions`, after any
 *  request still being typed there, and say how that ended. */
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

  const turn = typeAfter({
    previous: typing.get(session.id),
    id: session.id,
    text: submit.text,
    deadline: receivedAt + COMPOSER_WAIT_MS
  });
  typing.set(session.id, turn);
  const delivery = await turn;
  const isLastQueued = typing.get(session.id) === turn;
  if (isLastQueued) {
    typing.delete(session.id);
  }

  return delivery;
}
