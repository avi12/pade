/** Why a text over that size is not sent; PADE's own `tooLarge` refusal says the same. */
export declare const TOO_LONG_MESSAGE = "The text is longer than PADE accepts";
/**
 * The text as PADE accepts it: line endings as `\n`, no control character but newline and tab (so it can never end
 * PADE's bracketed paste early or type a key into the agent), trimmed.
 */
export declare function sanitize(text: string): string;
/** Whether PADE takes a text this long. */
export declare function isWithinSizeLimit(text: string): boolean;
