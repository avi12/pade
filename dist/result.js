// What a plugin gets back from sending text to a PADE session.
/** How a message to a PADE session ended. */
export const PadeSendStatus = {
    /** Typed into the session's composer and submitted. */
    DELIVERED: "delivered",
    /** PADE closed the session, stopped offering it, or quit. */
    SESSION_GONE: "sessionGone",
    /** Not sent or refused: `message` says why. */
    FAILED: "failed"
};
/** A result that says the text did not reach the session, and why. */
export function failed(message) {
    return {
        status: PadeSendStatus.FAILED,
        message
    };
}
