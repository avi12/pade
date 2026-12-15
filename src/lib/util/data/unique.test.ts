import { describe, expect, it } from "vitest";

import { unique, uniqueBy } from "@/lib/util/data/unique";

describe("uniqueBy", () => {
  it("keeps the first item of each key, in order", () => {
    const items = [
      {
         id: "a",
         note: "first" 
      },
      {
         id: "b",
         note: "only" 
      },
      {
         id: "a",
         note: "repeat" 
      }
    ];
    expect(
      uniqueBy({
       items,
       key: item => item.id 
    })
    ).toEqual([items[0], items[1]]);
  });
});

describe("unique", () => {
  it("keeps each value once, in order", () => {
    expect(unique(["x", "y", "x", "z", "y"])).toEqual(["x", "y", "z"]);
  });
});
