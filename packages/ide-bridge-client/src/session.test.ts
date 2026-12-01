import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { test } from "vitest";

import { bridgeDirectory, findBridgeFile } from "./discovery.ts";
import type { PadeEnvironment } from "./discovery.ts";
import { PadeSendStatus } from "./result.ts";
import { findPadeSession } from "./session.ts";
import { sanitize } from "./text.ts";
import { BRIDGE_PROTOCOL_VERSION } from "./wire.ts";

const TOKEN = "0123456789abcdef0123456789abcdef";
const SESSION_ID = "session-1794300102495-3";
const PIPE_SUFFIX_BYTES = 16;
const ESCAPE = String.fromCharCode(0x1b);
const IS_WINDOWS = process.platform === "win32";

type Answer = (request: { type: string; requestId?: number; text?: string; sessionId?: string }) => object | undefined;

function scratchEnvironment() {
  const root = mkdtempSync(path.join(tmpdir(), "pade-bridge-"));
  return {
    variables: {
      LOCALAPPDATA: root
    },
    home: root,
    isWindows: IS_WINDOWS
  } satisfies PadeEnvironment;
}

function newEndpoint(environment: PadeEnvironment) {
  const suffix = randomBytes(PIPE_SUFFIX_BYTES).toString("hex");
  return IS_WINDOWS
    ? String.raw`\\.\pipe\pade-ide-bridge-` + suffix
    : path.join(environment.home, `ide-bridge-${suffix}.sock`);
}

function publish({
  environment,
  projectRoot,
  endpoint,
  processId = process.pid,
  updatedAt = Date.now(),
  name = "project"
}: {
  environment: PadeEnvironment;
  projectRoot: string;
  endpoint: string;
  processId?: number;
  updatedAt?: number;
  name?: string;
}) {
  const directory = bridgeDirectory(environment) ?? assert.fail("no bridge directory");
  mkdirSync(directory, { recursive: true });
  const file = {
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    projectRoot,
    endpoint,
    token: TOKEN,
    processId,
    session: {
      id: SESSION_ID,
      agent: "claude",
      conversationId: null
    },
    updatedAt
  };
  writeFileSync(path.join(directory, `${name}.json`), JSON.stringify(file));
}

/** A fake PADE: answers a right hello with welcome, then each request with `answer`; records what it was sent. */
async function listen({ endpoint, answer }: { endpoint: string; answer: Answer }) {
  const received: Parameters<Answer>[0][] = [];
  const server = net.createServer(socket => {
    let pending = "";
    socket.on("data", chunk => {
      pending += chunk.toString("utf8");
      for (let end = pending.indexOf("\n"); end >= 0; end = pending.indexOf("\n")) {
        const request: Parameters<Answer>[0] = JSON.parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
        received.push(request);
        const reply =
          request.type === "hello"
            ? {
                type: "welcome",
                protocolVersion: BRIDGE_PROTOCOL_VERSION
              }
            : answer(request);
        if (reply !== undefined) {
          socket.write(`${JSON.stringify(reply)}\n`);
        }
      }
    });
  });
  await new Promise<void>(resolve => server.listen(endpoint, resolve));
  return {
    received,
    close: () => new Promise(resolve => server.close(resolve))
  };
}

test("a session PADE offers for the project takes text, sanitized", async () => {
  const environment = scratchEnvironment();
  const endpoint = newEndpoint(environment);
  const projectRoot = path.join(environment.home, "app");
  publish({
    environment,
    projectRoot: `${projectRoot}${path.sep}`,
    endpoint
  });
  const pade = await listen({
    endpoint,
    answer: ({ requestId }) => ({
      type: "delivered",
      requestId
    })
  });

  const session = await findPadeSession({
    projectRoot,
    environment
  });
  const result = await session?.send(`  Explain this${ESCAPE}[2J\r\nplease  `);
  await pade.close();

  assert.equal(session?.agent, "claude");
  assert.deepEqual(result, { status: PadeSendStatus.DELIVERED });
  assert.deepEqual(
    pade.received.map(({ type }) => type),
    ["hello", "submit"]
  );
  assert.equal(pade.received.at(1)?.sessionId, SESSION_ID);
  assert.equal(pade.received.at(1)?.text, "Explain this[2J\nplease");
});

test("PADE's reason for a refusal becomes the message", async () => {
  const environment = scratchEnvironment();
  const endpoint = newEndpoint(environment);
  publish({
    environment,
    projectRoot: environment.home,
    endpoint
  });
  const pade = await listen({
    endpoint,
    answer: ({ requestId }) => ({
      type: "failed",
      requestId,
      reason: "notDelivered"
    })
  });

  const session = await findPadeSession({
    projectRoot: environment.home,
    environment
  });
  const result = await session?.send("hello");
  await pade.close();

  assert.deepEqual(result, {
    status: PadeSendStatus.FAILED,
    message: "PADE could not type the text into the session"
  });
});

test("a reply to another request is a failure", async () => {
  const environment = scratchEnvironment();
  const endpoint = newEndpoint(environment);
  publish({
    environment,
    projectRoot: environment.home,
    endpoint
  });
  const pade = await listen({
    endpoint,
    answer: () => ({
      type: "delivered",
      requestId: -1
    })
  });

  const session = await findPadeSession({
    projectRoot: environment.home,
    environment
  });
  const result = await session?.send("hello");
  await pade.close();

  assert.equal(result?.status, PadeSendStatus.FAILED);
});

test("a bridge nobody listens on any more is a session gone", async () => {
  const environment = scratchEnvironment();
  publish({
    environment,
    projectRoot: environment.home,
    endpoint: newEndpoint(environment)
  });

  const session = await findPadeSession({
    projectRoot: environment.home,
    environment
  });

  assert.deepEqual(await session?.send("hello"), { status: PadeSendStatus.SESSION_GONE });
});

test("empty text is never sent", async () => {
  const environment = scratchEnvironment();
  publish({
    environment,
    projectRoot: environment.home,
    endpoint: newEndpoint(environment)
  });

  const session = await findPadeSession({
    projectRoot: environment.home,
    environment
  });

  assert.equal((await session?.send(` ${ESCAPE} `))?.status, PadeSendStatus.FAILED);
});

test("the newest file whose PADE runs wins, other projects and foreign endpoints never", async () => {
  const environment = scratchEnvironment();
  const projectRoot = environment.home;
  const live = newEndpoint(environment);
  const now = Date.now();
  publish({
    environment,
    projectRoot,
    endpoint: live,
    updatedAt: now - 1,
    name: "live"
  });
  publish({
    environment,
    projectRoot,
    endpoint: newEndpoint(environment),
    processId: 1,
    updatedAt: now,
    name: "dead"
  });
  publish({
    environment,
    projectRoot: path.join(projectRoot, "other"),
    endpoint: newEndpoint(environment),
    name: "other"
  });
  publish({
    environment,
    projectRoot,
    endpoint: String.raw`\\.\pipe\someone-else`,
    updatedAt: now,
    name: "foreign"
  });

  const file = await findBridgeFile({
    projectRoot,
    environment,
    isAlive: processId => processId === process.pid
  });

  assert.equal(file?.endpoint, live);
});

test("no discovery folder is no session", async () => {
  const environment = scratchEnvironment();

  assert.equal(
    await findPadeSession({
      projectRoot: environment.home,
      environment
    }),
    undefined
  );
});

test("sanitize keeps newlines and tabs and drops every other control character", () => {
  assert.equal(sanitize(`a\tb\r\nc\rd${ESCAPE}\u0085e`), "a\tb\nc\nde");
});
