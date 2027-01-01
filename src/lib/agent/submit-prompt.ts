// Typing a request into a running agent's composer the way that survives every
// TUI: deliver it as a paste, let it settle, then submit with a SEPARATE Enter -
// re-sent until the agent is seen working. A TUI guards against the Enter that
// immediately follows a bracketed paste (so a pasted multi-line block isn't
// submitted by accident), and Codex's guard outlasts a back-to-back retry burst:
// all four rapid Enters were eaten, leaving the request unsent in the composer.
// A settled composer submits on a single Enter (verified live), so wait out the
// paste first, then re-send only the Enter, never the pasted text. An agent
// already mid-turn reads as working at once, so it gets the one Enter that
// queues the request between its steps.
//
// Every request holds the session's input (terminal/pty/session-input) from
// its paste to its last Enter, so two never interleave. The composer is waited
// on outside that hold, so a user's own paste is never stuck behind it, and
// checked again inside it, right before the first byte.

import { isComposing, whenComposerFree } from "@/lib/stores/session/composerDrafts.svelte";
import { sessionStatus } from "@/lib/stores/session/sessions.svelte";
import { SUBMIT_VERIFY_MS } from "@/lib/terminal/activity/activity-timing";
import { pastedText, PROMPT_SUBMIT } from "@/lib/terminal/input/terminal-input";
import { withSessionInput } from "@/lib/terminal/pty/session-input";
import type { SessionWrite } from "@/lib/terminal/pty/session-input";
import { SessionStatus } from "@/lib/types/agent";

const SUBMIT_SETTLE_MS = 1_200;
const SUBMIT_ATTEMPTS = 6;

type Wait = (milliseconds: number) => Promise<unknown>;

interface ComposerTurn {
  id: string;
  wait: Wait;
  /** True once the request is no longer wanted; checked before each wait for
   *  the composer and right before the first byte, and then it throws. */
  isStale: () => boolean;
}

function throwIfStale(isStale: () => boolean) {
  if (isStale()) {
    throw new Error("the request is no longer wanted");
  }
}

/** Run `type` holding the session's input, once its composer is free: never
 *  into the middle of what the user is typing, nor over a draft they left,
 *  where it would be submitted fused with their words. */
async function typeWhenComposerFree({
  id,
  wait,
  isStale,
  type
}: ComposerTurn & { type: (write: SessionWrite) => Promise<void> }) {
  let isTyped = false;
  while (!isTyped) {
    await whenComposerFree({
      id,
      async wait(milliseconds) {
        throwIfStale(isStale);
        await wait(milliseconds);
      }
    });
    isTyped = await withSessionInput({
      id,
      async operation(write) {
        throwIfStale(isStale);

        if (isComposing(id)) {
          return false;
        }

        await type(write);
        return true;
      }
    });
  }
}

/** Paste `text` into a session's composer and submit it, once the composer is
 *  free. `wait` is the caller's delay, so one that tears down its timers on
 *  dispose can cancel the wait and the retries. */
export async function submitPastedPrompt({
  id,
  text,
  wait,
  isStale = () => false
}: Omit<ComposerTurn, "isStale"> & Partial<Pick<ComposerTurn, "isStale">> & { text: string }) {
  await typeWhenComposerFree({
    id,
    wait,
    isStale,
    async type(write) {
      await write(pastedText(text));
      await wait(SUBMIT_SETTLE_MS);

      for (let attempt = 0; attempt < SUBMIT_ATTEMPTS; attempt += 1) {
        await write(PROMPT_SUBMIT);
        await wait(SUBMIT_VERIFY_MS);

        if (sessionStatus(id) === SessionStatus.enum.working) {
          return;
        }
      }
    }
  });
}

/** How long a typed slash command sits before its Enter, so the TUI's command
 *  menu has caught up with the line. */
const COMMAND_SETTLE_MS = 400;

/** Type a slash command (`/goal clear`) into a session's composer and submit it
 *  once - typed, not pasted, so the agent reads it as a command, and once the
 *  composer is free like any request PADE types. A command may start no turn, so
 *  there is no working state to wait for and re-send on. */
export async function submitTypedCommand({ id, command, wait }: { id: string; command: string; wait: Wait }) {
  await typeWhenComposerFree({
    id,
    wait,
    isStale: () => false,
    async type(write) {
      await write(command);
      await wait(COMMAND_SETTLE_MS);
      await write(PROMPT_SUBMIT);
    }
  });
}
