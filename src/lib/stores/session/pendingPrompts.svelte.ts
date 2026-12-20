// A session's first prompt while it is still waiting to be delivered - the one
// home of it. Launching a session with a prompt files it here; the pane's
// delivery (lib/terminal/input/initial-prompt-delivery) reads it and clears it
// once the agent has really taken it up. Until then it rides along wherever the
// session goes: a reload re-attaches with it, and a hand-off to another window
// carries it there, so a session moved before its prompt went in still gets it.
// Whether it was already typed into the agent rides along too, so a pane that takes
// over before that was confirmed checks first instead of typing it a second time.
// A restart drops it - the restarted agent resumes rather than re-sends.

import { SvelteMap } from "svelte/reactivity";

import { registerSessionState, SessionStateKey } from "@/lib/session/lifecycle/session-scope";
import { z } from "@/lib/zod";
import { NonEmptyText } from "@/lib/zod-guard";

const PendingPrompt = z.object({
  prompt: NonEmptyText,
  isTyped: z.boolean()
});
type PendingPrompt = z.infer<typeof PendingPrompt>;

const pending = new SvelteMap<string, PendingPrompt>();

/** File a session's first prompt for delivery - a session launched without one
 *  has nothing pending. */
export function setPendingPrompt({ id, prompt }: { id: string; prompt: string | undefined }) {
  if (prompt === undefined) {
    return;
  }

  pending.set(id, {
    prompt,
    isTyped: false
  });
}

/** The session's first prompt, while it still waits to be delivered. */
export function pendingPrompt(id: string) {
  return pending.get(id)?.prompt;
}

/** Whether the pending prompt was already typed into the agent, its submission
 *  not yet confirmed. */
export function isPendingPromptTyped(id: string) {
  return pending.get(id)?.isTyped ?? false;
}

/** The pending prompt is being typed into the agent. */
export function markPendingPromptTyped(id: string) {
  const waiting = pending.get(id);
  if (waiting) {
    pending.set(id, {
      ...waiting,
      isTyped: true
    });
  }
}

/** The prompt went in (or delivery gave up on it): nothing is pending anymore. */
export function clearPendingPrompt(id: string) {
  pending.delete(id);
}

registerSessionState({
  key: SessionStateKey.enum.pendingPrompt,
  state: {
    forget: clearPendingPrompt,
    save: id => pending.get(id),
    restore({ id, saved }) {
      const parsed = PendingPrompt.safeParse(saved);
      if (parsed.success) {
        pending.set(id, parsed.data);
      }
    }
  }
});
