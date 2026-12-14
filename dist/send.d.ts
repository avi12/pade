import type { BridgeFile } from "./discovery.ts";
/** Types `text` into the session the discovery file offers and submits it; one connection per message. */
export declare function sendToPade({ file, text, isWindows }: {
    file: BridgeFile;
    text: string;
    isWindows: boolean;
}): Promise<{
    status: "failed";
    message: string;
} | {
    status: "delivered" | "sessionGone";
}>;
