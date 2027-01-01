import { describe, expect, it } from "vitest";

import { panelCount, panelRefresh, setPanelHeader } from "@/lib/stores/ui/sidePanel.svelte";

describe("panel header", () => {
  it("is cleared by its own publisher's teardown", () => {
    const clear = setPanelHeader({
      count: 3,
      refresh: null
    });
    clear();
    expect(panelCount()).toBeNull();
  });

  it("keeps the next panel's header when the previous one tears down late", () => {
    const clearLeaving = setPanelHeader({
      count: 3,
      refresh: null
    });
    function refresh() {
      return undefined;
    }

    setPanelHeader({
      count: 7,
      refresh
    });
    clearLeaving();
    expect(panelCount()).toBe(7);
    expect(panelRefresh()).toBe(refresh);
  });
});
