import { describe, expect, it } from "vitest";

import { createVersionedAdopter, replaceRecord } from "@/lib/settings/settings-state";

describe("settings adoption", () => {
  it("replaces records so removed optional keys do not survive", () => {
    const current: Record<string, unknown> = {
      themeMode: "dark",
      monoFont: "Fira Code"
    };

    replaceRecord({
      target: current,
      fresh: {
        themeMode: "light"
      }
    });

    expect(current).toEqual({ themeMode: "light" });
  });

  it("rejects a response older than the latest adopted response", () => {
    let current = "initial";
    const versions = createVersionedAdopter<string>({
      adopt: fresh => (current = fresh)
    });
    const older = versions.begin();
    const newer = versions.begin();

    expect(
      versions.adopt({
        fresh: "newer",
        version: newer
      })
    ).toBe(true);
    expect(
      versions.adopt({
        fresh: "older",
        version: older
      })
    ).toBe(false);
    expect(current).toBe("newer");
  });
});
