// Tauri's `invoke` and `listen`, with callback ids that cannot collide.
//
// Rust answers a call, and delivers each event, by the id of a callback the
// page registered in Tauri's callback map. Tauri draws that id at random and
// never checks it is free: when an `invoke`'s one-shot reply callback draws the
// id of a live event listener, it takes the listener's place and deletes it on
// reply. Rust keeps sending that listener's events to an id nobody holds
// ("Couldn't find callback id"), and a terminal pane silently stops painting
// its agent's output. Over days of polling the odds come due. Here every id is
// drawn until it is free, so PADE's own calls never evict one another.

import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import type { InvokeArgs } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";

import { z } from "@/lib/zod";

/** What Tauri's IPC bridge hands Rust: the command and the ids of its two answers. */
interface IpcMessage {
  cmd: string;
  callback: number;
  error: number;
  payload: unknown;
  options: undefined;
}

/** The parts of `window.__TAURI_INTERNALS__` a call is made from. */
const CallbackInternals = z.object({
  callbacks: z.custom<Map<number, (data: unknown) => void>>(callbacks => callbacks instanceof Map),
  ipc: z.custom<(message: IpcMessage) => void>(ipc => typeof ipc === "function")
});
type CallbackInternals = z.infer<typeof CallbackInternals>;

declare global {
  /** Tauri's bridge, set on the page before any app code runs. */
  var __TAURI_INTERNALS__: unknown;
}

/** An event as Rust delivers it to a listener's callback. */
const DeliveredEvent = z.object({ payload: z.unknown() });
/** The event plugin's id for a listener, which unlistening hands back. */
const EventId = z.number();

const EVENT_LISTEN_COMMAND = "plugin:event|listen";
const EVENT_UNLISTEN_COMMAND = "plugin:event|unlisten";
const LISTEN_TARGET_KIND = "AnyLabel";

/** Checked in place, not parsed: a parsed copy would be a different map. */
function isCallbackInternals(internals: unknown): internals is CallbackInternals {
  return CallbackInternals.safeParse(internals).success;
}

/** Tauri's bridge when it is the one this module knows how to drive, else
 *  undefined (a test stub, a changed Tauri), which falls back to Tauri's own calls. */
function callbackInternals() {
  const internals = globalThis.__TAURI_INTERNALS__;
  return isCallbackInternals(internals) ? internals : undefined;
}

/** Register `handle` under an id no callback holds right now. */
function register({ internals, handle }: { internals: CallbackInternals; handle: (data: unknown) => void }) {
  const drawn = new Uint32Array(1);
  let id = 0;
  do {
    crypto.getRandomValues(drawn);
    id = drawn[0] ?? 0;
  } while (internals.callbacks.has(id));

  internals.callbacks.set(id, handle);
  return id;
}

function call({ internals, command, payload }: { internals: CallbackInternals; command: string; payload: unknown }) {
  return new Promise<unknown>((resolve, reject) => {
    const answers = {
      reply: 0,
      failure: 0
    };
    function forgetAnswers() {
      internals.callbacks.delete(answers.reply);
      internals.callbacks.delete(answers.failure);
    }

    answers.reply = register({
      internals,
      handle(reply) {
        forgetAnswers();
        resolve(reply);
      }
    });
    answers.failure = register({
      internals,
      handle(failure) {
        forgetAnswers();
        reject(failure);
      }
    });
    internals.ipc({
      cmd: command,
      callback: answers.reply,
      error: answers.failure,
      payload: payload ?? {},
      options: undefined
    });
  });
}

/** Tauri's `invoke`, with ids that never evict a live callback. */
export async function invoke({ command, payload }: { command: string; payload?: InvokeArgs }) {
  const internals = callbackInternals();
  if (!internals) {
    return await tauriInvoke(command, payload);
  }

  return await call({
    internals,
    command,
    payload
  });
}

/** Ask Rust to deliver `event` to `handlerId`; a refusal frees the handler's id. */
async function subscribe({
  internals,
  event,
  target,
  handlerId
}: {
  internals: CallbackInternals;
  event: string;
  target: string;
  handlerId: number;
}) {
  try {
    const reply = await call({
      internals,
      command: EVENT_LISTEN_COMMAND,
      payload: {
        event,
        target: {
          kind: LISTEN_TARGET_KIND,
          label: target
        },
        handler: handlerId
      }
    });
    return EventId.parse(reply);
  } catch (error) {
    internals.callbacks.delete(handlerId);
    throw error;
  }
}

/** Tauri's `listen` for events aimed at the window labelled `target`, with a
 *  handler id no reply can evict. Resolves to the unlisten function. */
export async function listen({
  event,
  target,
  handler
}: {
  event: string;
  target: string;
  handler: (received: { payload: unknown }) => void;
}) {
  const internals = callbackInternals();
  if (!internals) {
    const unlisten = await tauriListen(event, handler, { target });
    return async () => {
      unlisten();
    };
  }

  const handlerId = register({
    internals,
    handle(received) {
      handler(DeliveredEvent.parse(received));
    }
  });
  const eventId = await subscribe({
    internals,
    event,
    target,
    handlerId
  });
  return async () => {
    internals.callbacks.delete(handlerId);
    await call({
      internals,
      command: EVENT_UNLISTEN_COMMAND,
      payload: {
        event,
        eventId
      }
    });
  };
}
