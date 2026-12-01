// What a plugin gets back from sending text to a PADE session.

/** How a message to a PADE session ended. */
export const PadeSendStatus = {
  /** Typed into the session's composer and submitted. */
  DELIVERED: "delivered",
  /** PADE closed the session, stopped offering it, or quit. */
  SESSION_GONE: "sessionGone",
  /** Not sent or refused: `message` says why. */
  FAILED: "failed"
} as const;

/** How a message to a PADE session ended: `status`, and for a failure the `message` to show the user. */
export type PadeSendResult =
  | { readonly status: typeof PadeSendStatus.DELIVERED | typeof PadeSendStatus.SESSION_GONE }
  | {
      readonly status: typeof PadeSendStatus.FAILED;
      readonly message: string;
    };

/** A result that says the text did not reach the session, and why. */
export function failed(message: string) {
  return {
    status: PadeSendStatus.FAILED,
    message
  } satisfies PadeSendResult;
}
