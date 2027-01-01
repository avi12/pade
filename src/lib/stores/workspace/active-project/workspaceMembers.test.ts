import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as messagingModule from "@/lib/ipc/messaging";
import { sendMessage } from "@/lib/ipc/messaging";
import {
  activeMemberIn,
  branchOfMember,
  loadWorkspaceMembers,
  refreshMemberBranches,
  selectMember
} from "@/lib/stores/workspace/active-project/workspaceMembers.svelte";

const ROOT = "C:\\repositories\\avi\\pade";
const OTHER = "C:\\repositories\\avi\\youtube-time-manager";

vi.mock("@/lib/ipc/messaging", async importOriginal => {
  const messaging = await importOriginal<typeof messagingModule>();
  return {
    ...messaging,
    sendMessage: vi.fn(async (command: string) => {
      if (command === messaging.Command.MEMBERS_LIST) {
        return [
          {
            path: "",
            name: "pade",
            ecosystem: "javascript",
            repository: true
          }
        ];
      }

      if (command === messaging.Command.VCS_BRANCH_OF) {
        return {};
      }

      throw new Error(`unexpected command ${command}`);
    })
  };
});

describe("activeMemberIn", () => {
  beforeEach(async () => {
    await loadWorkspaceMembers(ROOT);
  });

  it("is the project itself until a member is picked", () => {
    expect(activeMemberIn(ROOT)).toBe(ROOT);
  });

  it("is the picked member once one is", () => {
    const companion = `${ROOT}\\companion`;
    selectMember(companion);
    expect(activeMemberIn(ROOT)).toBe(companion);
  });

  it("never answers for a project it does not hold", () => {
    // Opening a project launches its first agent before the census comes back.
    // Answering with the workspace just left would start the agent in the wrong
    // repository; answering with "" would start it in the user's home.
    selectMember(`${ROOT}\\companion`);
    expect(activeMemberIn(OTHER)).toBe(OTHER);
  });

  it("is the project itself while its own census is still in flight", async () => {
    const pending = loadWorkspaceMembers(OTHER);
    expect(activeMemberIn(OTHER)).toBe(OTHER);
    await pending;
    expect(activeMemberIn(OTHER)).toBe(OTHER);
  });
});

describe("refreshMemberBranches", () => {
  it("keeps the newest branch read when an older one resolves late", async () => {
    await loadWorkspaceMembers(ROOT);
    const older = Promise.withResolvers<Record<string, string>>();
    const newer = Promise.withResolvers<Record<string, string>>();
    vi.mocked(sendMessage)
      .mockImplementationOnce(async () => older.promise)
      .mockImplementationOnce(async () => newer.promise);

    const olderRefresh = refreshMemberBranches();
    const newerRefresh = refreshMemberBranches();
    newer.resolve({ [ROOT]: "feature" });
    await newerRefresh;
    older.resolve({ [ROOT]: "main" });
    await olderRefresh;

    expect(branchOfMember(ROOT)).toBe("feature");
  });
});
