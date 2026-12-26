import { describe, expect, it } from "vitest";

import { UsageWindowKind } from "@/lib/types/usage";
import { boostMark } from "@/lib/usage/groups/usage-boost";

const BOOST = {
  from: "2026-12-21T19:00:00Z",
  to: "2027-01-04T00:00:00Z",
  label: "2x",
  partialLabel: "Up to 2x"
};

const DURING = Date.parse("2026-12-26T12:00:00Z");

const AFTER = Date.parse("2027-01-04T00:00:01Z");

const INSIDE_RESET = "2027-01-02T01:00:00Z";

function usageWindow({ kind, resetsAt }: { kind: UsageWindowKind; resetsAt: string }) {
  return {
    key: kind,
    kind,
    label: kind,
    utilization: 10,
    resetsAt
  };
}

const WEEKLY_INSIDE = usageWindow({
  kind: UsageWindowKind.enum.weekly,
  resetsAt: INSIDE_RESET
});

describe("boostMark", () => {
  it("marks a weekly window the boost covers to its reset", () => {
    const mark = boostMark({
      boost: BOOST,
      window: WEEKLY_INSIDE,
      now: DURING
    });

    expect(mark.mark).toBe("2x");
    expect(mark.tooltip).toContain("goes 2x as far until");
  });

  it("marks a window that resets after the boost ends as only partly covered", () => {
    const outlasting = usageWindow({
      kind: UsageWindowKind.enum.session,
      resetsAt: "2027-01-04T03:00:00Z"
    });
    const mark = boostMark({
      boost: BOOST,
      window: outlasting,
      now: DURING
    });

    expect(mark.mark).toBe("Up to 2x");
  });

  it("leaves a model window, an ended boost and a missing one unmarked", () => {
    const model = usageWindow({
      kind: UsageWindowKind.enum.model,
      resetsAt: INSIDE_RESET
    });
    const marks = [
      boostMark({
        boost: BOOST,
        window: model,
        now: DURING
      }),
      boostMark({
        boost: BOOST,
        window: WEEKLY_INSIDE,
        now: AFTER
      }),
      boostMark({
        boost: null,
        window: WEEKLY_INSIDE,
        now: DURING
      })
    ];

    expect(marks.map(mark => mark.mark)).toEqual(["", "", ""]);
  });
});
