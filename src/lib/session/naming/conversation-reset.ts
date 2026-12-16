// The commands that start a session's conversation over, so its name stands for
// nothing any more.

const RESET_COMMANDS = new Set(["/new", "/clear", "/reset"]);

/** Whether a line the user sent starts the conversation afresh. */
export function isConversationReset(sent: string) {
  return RESET_COMMANDS.has(sent.trim().toLowerCase());
}
