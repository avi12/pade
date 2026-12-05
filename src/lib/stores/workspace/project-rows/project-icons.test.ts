import { describe, expect, it, vi } from "vitest";

import type * as messagingModule from "@/lib/ipc/messaging";
import {
  projectIcon,
  refreshCachedProjectIcon,
  revalidateProjectIcons
} from "@/lib/stores/workspace/project-rows/projectIcons.svelte";
import { ProjectIcon } from "@/lib/types/workspace";

const mocks = vi.hoisted(() => ({
  projectIcons: vi.fn<(paths: string[]) => Promise<Record<string, unknown>>>()
}));

vi.mock("@/lib/ipc/messaging", async importOriginal => {
  const messaging = await importOriginal<typeof messagingModule>();
  return {
    ...messaging,
    sendMessage: vi.fn(async (_command: string, data: { paths: string[] }) => mocks.projectIcons(data.paths))
  };
});

function isAccepted(dataUrl: string) {
  return ProjectIcon.safeParse({
    source: "readme",
    file: "a.svg",
    dataUrl
  }).success;
}

describe("project icons", () => {
  it("only re-reads a changed project a row has shown", async () => {
    revalidateProjectIcons();
    await refreshCachedProjectIcon("C:\\projects\\never-shown");

    expect(mocks.projectIcons).not.toHaveBeenCalled();
    expect(projectIcon("C:\\projects\\never-shown")).toBeUndefined();
  });

  it("accepts an image data URL and nothing else", () => {
    expect(isAccepted("data:image/svg+xml;base64,PHN2Zz4=")).toBe(true);
    expect(isAccepted("data:text/html;base64,PGI+")).toBe(false);
    expect(isAccepted("https://example.com/a.png")).toBe(false);
  });
});
