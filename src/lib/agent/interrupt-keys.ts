// The key each agent answers to when PADE must interrupt its running turn
// through its terminal, and whether its hook can hold a pause instead. Usage
// pacing presses it (lib/stores/usage/pacingInterrupt).
//
// One table, each entry from the agent's own build:
//
//   * Claude Code 2.1.302: Esc is `chat:cancel`, in the Chat context, which the
//     user may rebind in ~/.claude/keybindings.json.
//   * OpenCode: `session_interrupt` is Esc, pressed twice within 5 s.
//   * Codex: Esc interrupts the turn.
//   * Copilot: Esc cancels.
//
// Any other agent runs in a terminal UI, where Esc is the interrupt.

import { AgentId } from "@/lib/agent/agent-icon";
import { Command, sendMessage } from "@/lib/ipc/messaging";
import { encodeChord, normalizeChord } from "@/lib/terminal/input/key-chord";
import type { ClaudeKeybindings } from "@/lib/types/agent";

/** One shortcut: its default chord, how many presses it takes, and the action
 *  a user may rebind it under (null where the agent reads no user keys). */
interface AgentShortcut {
  chord: string;
  presses: number;
  binding: {
    action: string;
    context: string;
  } | null;
}

interface AgentInterruptShortcuts {
  interrupt: AgentShortcut;
  /** Whether the agent's hook can hold each tool call through a rest (pause
   *  without killing anything) - else a pause interrupts its turn. */
  canHoldToolCalls: boolean;
}

const ESCAPE_CHORD = "escape";
const CLAUDE_CHAT_CONTEXT = "Chat";

const ESCAPE_ONCE: AgentShortcut = {
  chord: ESCAPE_CHORD,
  presses: 1,
  binding: null
};

/** What an agent with no entry of its own answers to. */
const TERMINAL_UI_SHORTCUTS: AgentInterruptShortcuts = {
  interrupt: ESCAPE_ONCE,
  canHoldToolCalls: false
};

const AGENT_INTERRUPT_SHORTCUTS: Readonly<Partial<Record<string, AgentInterruptShortcuts>>> = {
  [AgentId.CLAUDE]: {
    interrupt: {
      chord: ESCAPE_CHORD,
      presses: 1,
      binding: {
        action: "chat:cancel",
        context: CLAUDE_CHAT_CONTEXT
      }
    },
    canHoldToolCalls: true
  },
  [AgentId.OPENCODE]: {
    interrupt: {
      ...ESCAPE_ONCE,
      presses: 2
    },
    canHoldToolCalls: false
  }
};

/** The chord a shortcut is pressed with under the user's keybindings: the
 *  default while it still means this action (a user binding adds to the
 *  defaults), else the user's last chord for it, else none. Pure. */
function resolveChord({ shortcut, keybindings }: { shortcut: AgentShortcut; keybindings: ClaudeKeybindings | null }) {
  const binding = shortcut.binding;
  if (binding === null || keybindings === null) {
    return shortcut.chord;
  }

  const defaultChord = normalizeChord(shortcut.chord);
  let isDefaultKept = true;
  let userChord: string | null = null;
  for (const block of keybindings.bindings) {
    if (block.context !== binding.context) {
      continue;
    }

    for (const [chord, action] of Object.entries(block.bindings)) {
      const isThisAction = action === binding.action;
      if (normalizeChord(chord) === defaultChord) {
        isDefaultKept = isThisAction;
      }

      if (isThisAction) {
        userChord = chord;
      }
    }
  }

  return isDefaultKept ? shortcut.chord : userChord;
}

function keyPress({ shortcut, keybindings }: { shortcut: AgentShortcut; keybindings: ClaudeKeybindings | null }) {
  const chord = resolveChord({
    shortcut,
    keybindings
  });
  const keystrokes = chord === null ? null : encodeChord(chord);
  return keystrokes === null
    ? null
    : {
        keystrokes,
        presses: shortcut.presses
      };
}

/** `command`'s interrupt under `keybindings`. Pure. */
export function interruptKeysOf({ command, keybindings }: { command: string; keybindings: ClaudeKeybindings | null }) {
  const shortcuts = AGENT_INTERRUPT_SHORTCUTS[command] ?? TERMINAL_UI_SHORTCUTS;
  return {
    interrupt: keyPress({
      shortcut: shortcuts.interrupt,
      keybindings
    }),
    canHoldToolCalls: shortcuts.canHoldToolCalls
  };
}

/** What an agent's turn is interrupted with, after the user's own keybindings -
 *  null where the user unbound it. */
export type InterruptKeys = ReturnType<typeof interruptKeysOf>;

/** A shortcut ready to press: each keystroke's bytes, and how many times. */
export type KeyPress = NonNullable<InterruptKeys["interrupt"]>;

/** The user's Claude keybindings, or null - also when the file can't be read
 *  or isn't the shape Claude takes, which Claude itself then ignores too. */
async function readClaudeKeybindings() {
  try {
    return await sendMessage(Command.CLAUDE_KEYBINDINGS);
  } catch (error) {
    console.warn("pade: could not read Claude's keybindings, using its defaults", error);
    return null;
  }
}

/** `command`'s interrupt as the user has it now, read fresh each time so a
 *  rebinding applies without a restart. Never rejects. */
export async function interruptKeys(command: string) {
  const keybindings = command === AgentId.CLAUDE ? await readClaudeKeybindings() : null;
  return interruptKeysOf({
    command,
    keybindings
  });
}
