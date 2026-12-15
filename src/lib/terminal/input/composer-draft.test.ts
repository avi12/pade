import { describe, expect, it } from "vitest";

import { nextDraftLength, nextDraftText } from "@/lib/terminal/input/composer-draft";
import { pastedText } from "@/lib/terminal/input/terminal-input";
import { CURSOR_UP, ENTER } from "@/lib/terminal/input/terminal-sequences";

function typed(inputs: string[]) {
  let length = 0;
  for (const data of inputs) {
    length = nextDraftLength({
      length,
      data
    });
  }

  return length;
}

describe("nextDraftLength", () => {
  it("counts what the user types", () => {
    expect(typed(["y", "o", "u ", "also"])).toBe(8);
  });

  it("empties on submit", () => {
    expect(typed(["fix it", ENTER])).toBe(0);
  });

  it("takes a character per backspace, never below empty", () => {
    expect(typed(["ab", "\x7f", "\x7f", "\x7f"])).toBe(0);
  });

  it("empties on the clearing keys", () => {
    expect(typed(["draft", "\x03"])).toBe(0);
    expect(typed(["draft", "\x15"])).toBe(0);
    expect(typed(["draft", "\x1b\x1b"])).toBe(0);
  });

  it("leaves a draft alone for arrows and a lone Esc", () => {
    expect(typed(["draft", CURSOR_UP, "\x1b"])).toBe(5);
  });

  it("leaves a draft alone for the terminal's replies to an agent's queries and Alt keys", () => {
    const colorReply = "\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\";
    const versionReply = "\x1bP>|xterm.js(5.5.0)\x1b\\";
    const altB = "\x1bb";
    expect(typed([colorReply, versionReply, altB])).toBe(0);
    expect(typed(["draft", colorReply])).toBe(5);
  });

  it("adds a paste without submitting it, even with a newline inside", () => {
    expect(typed(["see ", pastedText(`line one${ENTER}line two`)])).toBe(4 + 16);
  });
});

describe("nextDraftText", () => {
  it("sends what was typed when Enter comes", () => {
    const typed = nextDraftText({
      text: "fix the bu",
      data: "g"
    });
    expect(typed).toStrictEqual({
      text: "fix the bug",
      sent: ""
    });
    expect(
      nextDraftText({
        text: typed.text,
        data: ENTER
      })
    ).toStrictEqual({
      text: "",
      sent: "fix the bug"
    });
  });

  it("drops a character on Backspace and all of it on a clearing key", () => {
    expect(
      nextDraftText({
        text: "abc",
        data: "\x7f"
      }).text
    ).toBe("ab");
    expect(
      nextDraftText({
        text: "abc",
        data: "\x15"
      }).text
    ).toBe("");
  });

  it("keeps a paste as one line and ignores keys that are not text", () => {
    expect(
      nextDraftText({
        text: "see ",
        data: pastedText("one\ntwo")
      }).text
    ).toBe("see one two");
    expect(
      nextDraftText({
        text: "see",
        data: CURSOR_UP
      }).text
    ).toBe("see");
  });

  it("sends nothing for an empty Enter", () => {
    expect(
      nextDraftText({
        text: "  ",
        data: ENTER
      }).sent
    ).toBe("");
  });
});
