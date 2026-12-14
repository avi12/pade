import { z } from "zod";
declare const bridgeFileSchema: z.ZodObject<{
    protocolVersion: z.ZodLiteral<1>;
    projectRoot: z.ZodString;
    endpoint: z.ZodString;
    token: z.ZodString;
    processId: z.ZodInt;
    session: z.ZodObject<{
        id: z.ZodString;
        agent: z.ZodString;
    }, z.core.$strip>;
    updatedAt: z.ZodInt;
}, z.core.$strip>;
/** One discovery file: the project, the endpoint and token to reach PADE, and the session it offers. */
export type BridgeFile = z.infer<typeof bridgeFileSchema>;
/** Where the machine's environment puts what the discovery needs; a parameter so tests use a folder of their own. */
export interface PadeEnvironment {
    readonly variables: Readonly<Record<string, string | undefined>>;
    readonly home: string;
    readonly isWindows: boolean;
}
/** The folder of the discovery files, or `undefined` on a Windows machine without a local app data folder. */
export declare function bridgeDirectory({ variables, home, isWindows }: PadeEnvironment): string | undefined;
/** Whether the process still runs: a signal 0 checks without touching it, and a denied one still exists. */
export declare function isProcessAlive(processId: number): boolean;
/**
 * The discovery file PADE keeps for `projectRoot`, when a running PADE offers it: the newest one whose PADE still runs.
 * A live bridge is enough on its own: PADE publishes only a project it opened in an editor, and an IDE that was already
 * running when PADE asked it to open the project never sees PADE's environment.
 */
export declare function findBridgeFile({ projectRoot, environment, isAlive }: {
    projectRoot: string;
    environment: PadeEnvironment;
    isAlive: (processId: number) => boolean;
}): Promise<{
    protocolVersion: 1;
    projectRoot: string;
    endpoint: string;
    token: string;
    processId: number;
    session: {
        id: string;
        agent: string;
    };
    updatedAt: number;
} | undefined>;
export {};
