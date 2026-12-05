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

describe("project icons", () => {
  it("only re-reads a changed project a row has shown", async () => {
    revalidateProjectIcons();
    await refreshCachedProjectIcon("C:\\projects\\never-shown");

    expect(mocks.projectIcons).not.toHaveBeenCalled();
    expect(projectIcon("C:\\projects\\never-shown")).toBeUndefined();
  });

  it("accepts an image data URL and nothing else", () => {
    expect(ProjectIcon.safeParse({ dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" }).success).toBe(true);
    expect(ProjectIcon.safeParse({ dataUrl: "data:text/html;base64,PGI+" }).success).toBe(false);
    expect(ProjectIcon.safeParse({ dataUrl: "https://example.com/a.png" }).success).toBe(false);
  });
});
