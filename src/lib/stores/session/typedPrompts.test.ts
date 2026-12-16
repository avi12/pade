import { describe, expect, it } from "vitest";

import { forgetSession } from "@/lib/session/lifecycle/session-scope";
import { noteTypedInput, typedPrompts } from "@/lib/stores/session/typedPrompts.svelte";
import { ENTER } from "@/lib/terminal/input/terminal-sequences";

function typeLine({ id, line }: { id: string; line: string }) {
  for (const character of line) {
    noteTypedInput({
      id,
      data: character
    });
  }

  return noteTypedInput({
    id,
    data: ENTER
  });
}

describe("typedPrompts", () => {
  it("has none before anything was sent", () => {
    expect(typedPrompts("quiet")).toBeNull();
  });

  it("keeps what was sent, oldest first, for any agent", () => {
    typeLine({
      id: "typed",
      line: "fix the build"
    });
    typeLine({
      id: "typed",
      line: "now add tests"
    });

    expect(typedPrompts("typed")?.map(prompt => prompt.text)).toStrictEqual(["fix the build", "now add tests"]);
    forgetSession("typed");
    expect(typedPrompts("typed")).toBeNull();
  });

  it("says what a sent line was", () => {
    expect(
      typeLine({
        id: "sent",
        line: "/new"
      })
    ).toBe("/new");
    forgetSession("sent");
  });
});
