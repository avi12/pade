/** The `code` of an error Node threw (`ENOENT`, `ESRCH`), or `undefined` for anything else. */
export declare function nodeErrorCode(error: unknown): string | undefined;
/** An error's message, or the value as text: for a line that already says where it happened. */
export declare function errorMessage(error: unknown): string;
