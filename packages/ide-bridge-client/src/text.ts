// The text PADE types into a session: what it accepts, mirrored so a refusal is known before connecting.

/** The longest text PADE accepts, in UTF-8 bytes. */
const MAXIMUM_TEXT_BYTES = 64 * 1024;

/** Why a text over that size is not sent; PADE's own `tooLarge` refusal says the same. */
export const TOO_LONG_MESSAGE = "The text is longer than PADE accepts";

const LINE_FEED = "\n";
const TAB = "\t";
const LAST_C0_CONTROL = 0x1f;
const DELETE = 0x7f;
const LAST_C1_CONTROL = 0x9f;

function isControlCharacter(character: string) {
  const code = character.charCodeAt(0);
  const isC1 = code >= DELETE && code <= LAST_C1_CONTROL;
  return code <= LAST_C0_CONTROL || isC1;
}

/**
 * The text as PADE accepts it: line endings as `\n`, no control character but newline and tab (so it can never end
 * PADE's bracketed paste early or type a key into the agent), trimmed.
 */
export function sanitize(text: string) {
  return Array.from(text.replaceAll("\r\n", LINE_FEED).replaceAll("\r", LINE_FEED))
    .filter(character => character === LINE_FEED || character === TAB || !isControlCharacter(character))
    .join("")
    .trim();
}

/** Whether PADE takes a text this long. */
export function isWithinSizeLimit(text: string) {
  return Buffer.byteLength(text, "utf8") <= MAXIMUM_TEXT_BYTES;
}
