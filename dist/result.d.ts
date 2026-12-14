/** How a message to a PADE session ended. */
export declare const PadeSendStatus: {
    /** Typed into the session's composer and submitted. */
    readonly DELIVERED: "delivered";
    /** PADE closed the session, stopped offering it, or quit. */
    readonly SESSION_GONE: "sessionGone";
    /** Not sent or refused: `message` says why. */
    readonly FAILED: "failed";
};
/** How a message to a PADE session ended: `status`, and for a failure the `message` to show the user. */
export type PadeSendResult = {
    readonly status: typeof PadeSendStatus.DELIVERED | typeof PadeSendStatus.SESSION_GONE;
} | {
    readonly status: typeof PadeSendStatus.FAILED;
    readonly message: string;
};
/** A result that says the text did not reach the session, and why. */
export declare function failed(message: string): {
    status: "failed";
    message: string;
};
