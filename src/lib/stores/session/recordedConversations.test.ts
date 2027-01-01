import { describe, expect, it, vi } from "vitest";

import { fakeSubscription } from "@/lib/ipc/fake-subscription";

const backend = vi.hoisted(() => ({
  calls: new Array<string>(),
  answers: new Map<string, (conversations: object[]) => void>()
}));

vi.mock("@/lib/ipc/messaging", () => ({
  Command: {
    AGENT_CONVERSATIONS: "agent_conversations"
  },
  EventType: {
    AGENT_CONVERSATIONS_CHANGED: "agent://conversations-changed"
  },
  onMessage() {
    backend.calls.push("listen");
    return fakeSubscription();
  },
  sendMessage(_command: string, { project }: { project: string }) {
    backend.calls.push(project);
    const { promise, resolve } = Promise.withResolvers<object[]>();
    backend.answers.set(project, resolve);
    return promise;
  }
}));

const { recordedConversations, refreshRecordedConversations } =
  await import("@/lib/stores/session/recordedConversations.svelte");

describe("refreshRecordedConversations", () => {
  it("listens first, then reads every project without waiting on a slow one", async () => {
    const refreshed = refreshRecordedConversations(["c:/slow", "c:/fast"]);
    await vi.waitFor(() => expect(backend.calls).toEqual(["listen", "c:/slow", "c:/fast"]));

    backend.answers.get("c:/fast")?.([{ id: "fast" }]);
    await vi.waitFor(() => expect(recordedConversations("c:/fast")).toEqual([{ id: "fast" }]));
    expect(recordedConversations("c:/slow")).toEqual([]);

    backend.answers.get("c:/slow")?.([{ id: "slow" }]);
    await refreshed;
    expect(recordedConversations("c:/slow")).toEqual([{ id: "slow" }]);
  });
});
