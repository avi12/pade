import { describe, expect, it } from "vitest";

import { isConversationReset } from "@/lib/session/naming/conversation-reset";

describe("isConversationReset", () => {
  it("knows the commands that start over", () => {
    expect(["/new", "/clear", " /Reset "].map(isConversationReset)).toStrictEqual([true, true, true]);
  });

  it("leaves other lines and commands alone", () => {
    expect(["/new feature", "/compact", "start new", ""].map(isConversationReset)).toStrictEqual([
      false,
      false,
      false,
      false
    ]);
  });
});
