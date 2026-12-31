import { describe, expect, it } from "vitest";

import { millisecondsOf } from "@/lib/ui/tooltip/hint.svelte";

describe("millisecondsOf", () => {
  it("reads seconds and milliseconds as the CSS interest delay writes them", () => {
    expect(millisecondsOf("0.4s")).toBe(400);
    expect(millisecondsOf(" 400ms ")).toBe(400);
  });

  it("reads no delay from a value that is no time", () => {
    expect(millisecondsOf("")).toBe(0);
    expect(millisecondsOf("normal")).toBe(0);
    expect(millisecondsOf("4")).toBe(0);
  });
});
