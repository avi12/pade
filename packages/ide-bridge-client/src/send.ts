// One message to a PADE session over its IDE bridge: connect, hello, one submit, its reply, close. Never logs the token.
import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";

import type { BridgeFile } from "./discovery.ts";
import { errorMessage } from "./errors.ts";
import { failed, PadeSendStatus } from "./result.ts";
import type { PadeSendResult } from "./result.ts";
import { isWithinSizeLimit, sanitize, TOO_LONG_MESSAGE } from "./text.ts";
import { greetingProblem, helloLine, MAXIMUM_LINE_BYTES, resultOfReply, submitLine } from "./wire.ts";

/** How long to keep retrying a pipe that cannot be opened: PADE re-arms it between clients. */
const BUSY_RETRY_WINDOW_MS = 2_000;
const BUSY_RETRY_INTERVAL_MS = 50;
/** PADE pastes the text, lets the composer settle, then presses Enter until the agent works: several seconds. */
const EXCHANGE_TIMEOUT_MS = 40_000;
const LINE_FEED = 0x0a;
const TRAILING_CARRIAGE_RETURN = /\r$/u;

let nextRequestId = 1;

function connectOnce(endpoint: string) {
  return new Promise<net.Socket | undefined>(resolve => {
    const socket = net.createConnection(endpoint);
    socket.once("connect", () => resolve(socket));
    socket.once("error", () => {
      socket.destroy();
      resolve(undefined);
    });
  });
}

/** Opens the endpoint, retrying a busy pipe for a moment; `undefined` when nothing listens (PADE closed it or quit). */
async function open({ endpoint, isWindows }: { endpoint: string; isWindows: boolean }) {
  const deadline = Date.now() + BUSY_RETRY_WINDOW_MS;
  for (;;) {
    const socket = await connectOnce(endpoint);
    const shouldRetry = socket === undefined && isWindows && Date.now() < deadline;
    if (!shouldRetry) {
      return socket;
    }

    await delay(BUSY_RETRY_INTERVAL_MS);
  }
}

/**
 * The socket's lines; throws past PADE's line cap or on a socket error.
 *
 * @yields Each line, without its `\n` or a trailing `\r`.
 */
async function* linesOf(socket: net.Socket) {
  const chunks: AsyncIterable<Buffer> = socket;
  let pending = Buffer.alloc(0);
  for await (const chunk of chunks) {
    pending = Buffer.concat([pending, chunk]);
    for (let end = pending.indexOf(LINE_FEED); end >= 0; end = pending.indexOf(LINE_FEED)) {
      yield pending.subarray(0, end).toString("utf8").replace(TRAILING_CARRIAGE_RETURN, "");
      pending = pending.subarray(end + 1);
    }

    if (pending.length >= MAXIMUM_LINE_BYTES) {
      throw new Error(`PADE sent a line past ${MAXIMUM_LINE_BYTES} bytes`);
    }
  }
}

async function exchange({ socket, file, text }: { socket: net.Socket; file: BridgeFile; text: string }) {
  const lines = linesOf(socket);
  socket.write(helloLine(file.token));
  const greeting = await lines.next();
  if (greeting.done === true) {
    return failed("PADE refused the bridge token");
  }

  const problem = greetingProblem(greeting.value);
  if (problem !== undefined) {
    return failed(problem);
  }

  const requestId = nextRequestId;
  nextRequestId += 1;
  socket.write(
    submitLine({
      requestId,
      sessionId: file.session.id,
      text
    })
  );
  const reply = await lines.next();
  if (reply.done === true) {
    return failed("PADE closed the connection before answering");
  }

  return resultOfReply({
    line: reply.value,
    requestId
  });
}

/** Types `text` into the session the discovery file offers and submits it; one connection per message. */
export async function sendToPade({ file, text, isWindows }: { file: BridgeFile; text: string; isWindows: boolean }) {
  const sanitized = sanitize(text);
  if (sanitized === "") {
    return failed("The text is empty");
  }

  if (!isWithinSizeLimit(sanitized)) {
    return failed(TOO_LONG_MESSAGE);
  }

  const socket = await open({
    endpoint: file.endpoint,
    isWindows
  });
  if (socket === undefined) {
    return { status: PadeSendStatus.SESSION_GONE } satisfies PadeSendResult;
  }

  const timeout = AbortSignal.timeout(EXCHANGE_TIMEOUT_MS);
  timeout.addEventListener("abort", () =>
    socket.destroy(new Error(`PADE did not answer in ${EXCHANGE_TIMEOUT_MS} ms`))
  );
  try {
    return await exchange({
      socket,
      file,
      text: sanitized
    });
  } catch (error) {
    return failed(`The PADE bridge broke: ${errorMessage(error)}`);
  } finally {
    socket.destroy();
  }
}
