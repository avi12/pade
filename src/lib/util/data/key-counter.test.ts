import { describe, expect, it } from "vitest";

import { createKeyCounter } from "@/lib/util/data/key-counter";

describe("createKeyCounter", () => {
  it("counts up and down per key, dropping a key at zero", () => {
    const counter = createKeyCounter<string>();

    expect(counter.increment("a")).toBe(1);
    expect(counter.increment("a")).toBe(2);
    expect(counter.decrement("a")).toBe(1);
    expect(counter.isEmpty()).toBe(false);
    expect(counter.decrement("a")).toBe(0);
    expect(counter.isEmpty()).toBe(true);
  });

  it("never goes below zero for an unknown key", () => {
    const counter = createKeyCounter<string>();

    expect(counter.decrement("missing")).toBe(0);
    expect(counter.count("missing")).toBe(0);
  });

  it("forgets a key outright", () => {
    const counter = createKeyCounter<string>();
    counter.increment("a");
    counter.forget("a");

    expect(counter.count("a")).toBe(0);
  });
});
