export declare const BRIDGE_PROTOCOL_VERSION = 1;
/** The longest line either side sends: a full-size text, JSON-escaped, still fits. */
export declare const MAXIMUM_LINE_BYTES: number;
/** The first line of every connection, which opens the bridge with the discovery file's token. */
export declare function helloLine(token: string): string;
/** The one request after the welcome: type `text` into session `sessionId` and submit it. */
export declare function submitLine({ requestId, sessionId, text }: {
    requestId: number;
    sessionId: string;
    text: string;
}): string;
/** Why PADE's first line does not let the submit go ahead, or `undefined` when it welcomed it. */
export declare function greetingProblem(line: string): string | undefined;
/** PADE's answer to the submit `requestId`; a line for another request or of another shape is a failure. */
export declare function resultOfReply({ line, requestId }: {
    line: string;
    requestId: number;
}): {
    status: "failed";
    message: string;
} | {
    status: "delivered" | "sessionGone";
};
/** Whether `endpoint` is one PADE's bridge creates: its own pipe name on Windows, a socket path elsewhere. */
export declare function isBridgeEndpoint({ endpoint, isWindows }: {
    endpoint: string;
    isWindows: boolean;
}): boolean;
