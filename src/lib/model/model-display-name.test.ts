import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/stores/model/modelOptions.svelte", () => ({
  modelOption: ({ model }: { model: string }) =>
    model.startsWith("gemini-4-neon")
      ? {
          id: "gemini-4-neon",
          name: "Gemini Neon"
        }
      : undefined
}));

const { modelDisplayName } = await import("@/lib/model/model-display-name");

describe("modelDisplayName", () => {
  it("reads the agent's own catalog name", () => {
    expect(
      modelDisplayName({
        command: "agy",
        model: "gemini-4-neon"
      })
    ).toBe("Gemini Neon");
  });

  it("keeps a context variant the catalog entry doesn't carry", () => {
    expect(
      modelDisplayName({
        command: "agy",
        model: "gemini-4-neon[1m]"
      })
    ).toBe("Gemini Neon 1M");
  });

  it("reads the id when the catalog doesn't list the model", () => {
    expect(
      modelDisplayName({
        command: "claude",
        model: "claude-opus-5-5"
      })
    ).toBe("Opus 5.5");
  });
});
