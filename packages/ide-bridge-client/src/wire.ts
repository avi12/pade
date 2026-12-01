// PADE's IDE bridge, protocol version 1: newline-delimited UTF-8 JSON, one connection per message. PADE's
// `workspace/ide/bridge/protocol.rs` is the authority; the handshake (hello / welcome / versionMismatch) is frozen
// across versions, and a wrong token gets no answer.
import { z } from "zod";

import { failed, PadeSendStatus } from "./result.ts";
import type { PadeSendResult } from "./result.ts";
import { TOO_LONG_MESSAGE } from "./text.ts";

export const BRIDGE_PROTOCOL_VERSION = 1;

/** The longest line either side sends: a full-size text, JSON-escaped, still fits. */
export const MAXIMUM_LINE_BYTES = 512 * 1024;

/** PADE's `failed` reasons, a closed set grown only with a protocol version. */
const FAILURE_MESSAGE_OF_REASON = new Map([
  ["tooLarge", TOO_LONG_MESSAGE],
  ["invalidText", "PADE refused the text"],
  ["notDelivered", "PADE could not type the text into the session"]
]);

const WINDOWS_ENDPOINT_PREFIX = String.raw`\\.\pipe\pade-ide-bridge-`;
const HEX_DIGITS = /^[0-9a-f]+$/i;
const UNIX_ROOT = "/";
const LINE_FEED = "\n";

const greetingSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("welcome"),
    protocolVersion: z.literal(BRIDGE_PROTOCOL_VERSION)
  }),
  z.object({
    type: z.literal("versionMismatch"),
    protocolVersion: z.int()
  })
]);

const replySchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal([PadeSendStatus.DELIVERED, PadeSendStatus.SESSION_GONE]),
    requestId: z.int()
  }),
  z.object({
    type: z.literal(PadeSendStatus.FAILED),
    requestId: z.int(),
    reason: z.string()
  })
]);

function parseLine(line: string) {
  try {
    const value: unknown = JSON.parse(line);
    return value;
  } catch {
    return undefined;
  }
}

function lineOf(body: Readonly<Record<string, string | number>>) {
  return `${JSON.stringify(body)}${LINE_FEED}`;
}

/** The first line of every connection, which opens the bridge with the discovery file's token. */
export function helloLine(token: string) {
  return lineOf({
    type: "hello",
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    token
  });
}

/** The one request after the welcome: type `text` into session `sessionId` and submit it. */
export function submitLine({ requestId, sessionId, text }: { requestId: number; sessionId: string; text: string }) {
  return lineOf({
    type: "submit",
    requestId,
    sessionId,
    text
  });
}

/** Why PADE's first line does not let the submit go ahead, or `undefined` when it welcomed it. */
export function greetingProblem(line: string) {
  const parsed = greetingSchema.safeParse(parseLine(line));
  if (!parsed.success) {
    return "PADE sent an unreadable greeting";
  }

  const isWelcome = parsed.data.type === "welcome";
  return isWelcome
    ? undefined
    : `PADE speaks bridge protocol ${parsed.data.protocolVersion}, this client ${BRIDGE_PROTOCOL_VERSION}`;
}

/** PADE's answer to the submit `requestId`; a line for another request or of another shape is a failure. */
export function resultOfReply({ line, requestId }: { line: string; requestId: number }) {
  const parsed = replySchema.safeParse(parseLine(line));
  if (!parsed.success) {
    return failed("PADE sent an unreadable reply");
  }

  const reply = parsed.data;
  if (reply.requestId !== requestId) {
    return failed("PADE answered another request");
  }

  if (reply.type !== PadeSendStatus.FAILED) {
    return { status: reply.type } satisfies PadeSendResult;
  }

  return failed(FAILURE_MESSAGE_OF_REASON.get(reply.reason) ?? "PADE failed");
}

/** Whether `endpoint` is one PADE's bridge creates: its own pipe name on Windows, a socket path elsewhere. */
export function isBridgeEndpoint({ endpoint, isWindows }: { endpoint: string; isWindows: boolean }) {
  if (!isWindows) {
    return endpoint.startsWith(UNIX_ROOT);
  }

  const hasPrefix = endpoint.startsWith(WINDOWS_ENDPOINT_PREFIX);
  return hasPrefix && HEX_DIGITS.test(endpoint.slice(WINDOWS_ENDPOINT_PREFIX.length));
}
