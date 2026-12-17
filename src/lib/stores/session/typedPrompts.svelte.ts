// What the user typed into each session, read off the keys the pane sends. It is
// how topic changes are told for an agent that keeps no log PADE can read
// (session naming asks the log first), so every agent is renamed alike.

import { SvelteDate, SvelteMap } from "svelte/reactivity";

import type { UserPrompt } from "@/lib/ipc/domains/agent";
import { registerSessionState, SessionStateKey } from "@/lib/session/lifecycle/session-scope";
import { nextDraftText } from "@/lib/terminal/input/composer-draft";

/** More than a person types between two looks at a session, a naming apart. */
const MAXIMUM_TYPED_PROMPTS = 20;

interface Typed {
  draft: string;
  prompts: UserPrompt[];
}

const sessions = new SvelteMap<string, Typed>();

registerSessionState({
  key: SessionStateKey.enum.typedPrompts,
  state: {
    forget(id) {
      sessions.delete(id);
    }
  }
});

/** The user sent `data` to a session from its pane; what that sent as a line, "" when nothing. */
export function noteTypedInput({ id, data }: { id: string; data: string }) {
  const typed = sessions.get(id) ?? {
    draft: "",
    prompts: []
  };
  const { text, sent } = nextDraftText({
    text: typed.draft,
    data
  });
  typed.draft = text;

  if (sent !== "") {
    typed.prompts = [
      ...typed.prompts,
      {
        askedAt: new SvelteDate().toISOString(),
        text: sent
      }
    ].slice(-MAXIMUM_TYPED_PROMPTS);
  }

  sessions.set(id, typed);
  return sent;
}

/** What the user has sent a session lately, oldest first; null before any. */
export function typedPrompts(id: string) {
  const { prompts = [] } = sessions.get(id) ?? {};
  return prompts.length === 0 ? null : prompts;
}
