import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentSession } from "@/lib/types/agent";
import { IdeBridgeDelivery } from "@/lib/types/editor";
import type { IdeBridgeSubmit } from "@/lib/types/editor";

interface TypingLog {
  steps: string[];
  isComposerBusy: boolean;
  release: (() => void) | undefined;
}

const log: TypingLog = vi.hoisted(() => ({
  steps: [],
  isComposerBusy: false,
  release: undefined
}));

/** The request text that holds its typing until the test releases it. */
const HELD_TEXT = "first";
const COMPOSER_POLL_MS = 10;

vi.mock("@/lib/stores/session/composerDrafts.svelte", () => ({
  async whenComposerFree({ wait }: { wait: (milliseconds: number) => Promise<unknown> }) {
    if (log.isComposerBusy) {
      await wait(COMPOSER_POLL_MS);
    }
  }
}));
vi.mock("@/lib/agent/submit-prompt", () => ({
  async submitPastedPrompt({ id, text }: { id: string; text: string }) {
    log.steps.push(`start ${id} ${text}`);

    if (text === HELD_TEXT) {
      await new Promise<void>(resolve => {
        log.release = resolve;
      });
    }

    log.steps.push(`end ${id} ${text}`);
  }
}));

const { deliverIdeBridgeSubmit } = await import("@/lib/ide/ide-bridge-delivery");

const RESTARTED: Pick<AgentSession, "id" | "conversationId"> = {
  id: "session-2",
  conversationId: "conversation-a"
};

function submitFor({ sessionId, text }: { sessionId: string; text: string }) {
  const submit: IdeBridgeSubmit = {
    requestId: 0,
    sessionId,
    conversationId: "conversation-a",
    text
  };
  return submit;
}

async function deliver({
  sessionId,
  text,
  receivedAt = Date.now()
}: {
  sessionId: string;
  text: string;
  receivedAt?: number;
}) {
  return await deliverIdeBridgeSubmit({
    sessions: [RESTARTED],
    submit: submitFor({
      sessionId,
      text
    }),
    receivedAt
  });
}

describe("deliverIdeBridgeSubmit", () => {
  beforeEach(() => {
    log.steps.length = 0;
    log.isComposerBusy = false;
    log.release = undefined;
  });

  it("reaches a session a restart re-keyed by its conversation", async () => {
    const delivery = await deliver({
      sessionId: "session-1",
      text: "change this"
    });
    expect(delivery).toBe(IdeBridgeDelivery.enum.delivered);
    expect(log.steps).toEqual(["start session-2 change this", "end session-2 change this"]);
  });

  it("answers a session nobody has any more as gone", async () => {
    const delivery = await deliverIdeBridgeSubmit({
      sessions: [RESTARTED],
      submit: {
        ...submitFor({
          sessionId: "session-9",
          text: "change this"
        }),
        conversationId: null
      },
      receivedAt: Date.now()
    });
    expect(delivery).toBe(IdeBridgeDelivery.enum.sessionGone);
    expect(log.steps).toEqual([]);
  });

  it("types two requests to one session one after the other", async () => {
    const first = deliver({
      sessionId: RESTARTED.id,
      text: HELD_TEXT
    });
    const second = deliver({
      sessionId: RESTARTED.id,
      text: "second"
    });
    await vi.waitFor(() => expect(log.release).toBeDefined());
    expect(log.steps).toEqual([`start session-2 ${HELD_TEXT}`]);
    log.release?.();
    await Promise.all([first, second]);
    expect(log.steps).toEqual([
      `start session-2 ${HELD_TEXT}`,
      `end session-2 ${HELD_TEXT}`,
      "start session-2 second",
      "end session-2 second"
    ]);
  });

  it("gives up on a composer the user keeps busy past the deadline", async () => {
    log.isComposerBusy = true;
    const delivery = await deliver({
      sessionId: RESTARTED.id,
      text: "change this",
      receivedAt: 0
    });
    expect(delivery).toBe(IdeBridgeDelivery.enum.notDelivered);
    expect(log.steps).toEqual([]);
  });
});
