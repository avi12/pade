import { describe, expect, it } from "vitest";

import type { UserPrompt } from "@/lib/ipc/domains/agent";
import { judgeTopic, type NameBasis } from "@/lib/session/naming/topic-change";

/** Ask `requests` one at a time, a look after each; the ones that cost a chat. */
function namedAt(requests: string[]) {
  const asked: UserPrompt[] = [];
  const due: string[] = [];
  let basis: NameBasis | undefined;
  let label: string | undefined;
  for (const [i, text] of requests.entries()) {
    asked.push({
      askedAt: `2026-12-05T10:${String(i).padStart(2, "0")}:00Z`,
      text
    });
    // The look right after the request, then one with nothing new.
    for (let look = 0; look < 2; look++) {
      const verdict = judgeTopic({
        prompts: asked,
        basis,
        label,
        isForced: false
      });
      basis = verdict.basis;

      if (verdict.isDue) {
        due.push(text);
        label = "chat-name";
      }
    }
  }

  return due;
}

describe("topic change", () => {
  it("names once, then again only when the subject changes", () => {
    const login = "The login page rejects valid passwords after the session timeout";
    const dark = "Add a dark theme toggle to the settings panel, remembering the choice";
    expect(
      namedAt([
        login,
        "yes",
        "now run the tests again",
        "also log a warning when the password check fails",
        "the timeout should be thirty minutes, not five",
        "looks good, commit and push it",
        dark,
        "make the toggle follow the system theme by default",
        "continue"
      ])
    ).toEqual([login, dark]);
  });

  it("reads Hebrew, prefixes and final letters included", () => {
    const report = "הדוח החודשי של המכירות מציג סכומים שגויים בעמודה";
    const calendar = "בנה מסך התחברות באמצעות טביעת אצבע";
    expect(namedAt([report, "כן תודה", "גם בדוח השנתי הסכום של המכירה לא נכון אצל הלקוח הגדול", calendar])).toEqual([
      report,
      calendar
    ]);
  });

  it("reads an unspaced script", () => {
    const login = "修复登录页面的密码验证超时错误";
    const chart = "为销售报表添加柱状图和导出功能";
    expect(namedAt([login, "登录超时改为三十分钟", chart])).toEqual([login, chart]);
  });

  it("spends nothing on a name it finds already there", () => {
    const verdict = judgeTopic({
      prompts: [
        {
          askedAt: "2026-12-05T10:00:00Z",
          text: "rewrite the websocket reconnect backoff logic"
        }
      ],
      basis: undefined,
      label: "fix-login",
      isForced: false
    });
    expect(verdict.isDue).toBe(false);
  });

  it("leaves a name alone where the requests can't be read", () => {
    function judge({ label, isForced = false }: { label?: string; isForced?: boolean }) {
      return judgeTopic({
        prompts: null,
        basis: {
          words: [],
          seenAt: ""
        },
        label,
        isForced
      }).isDue;
    }

    expect(judge({})).toBe(true);
    expect(judge({ label: "fix-login" })).toBe(false);
    expect(
      judge({
        label: "fix-login",
        isForced: true
      })
    ).toBe(true);
  });

  it("asks again after an unusable reply only on a new topic or by hand", () => {
    const login = {
      askedAt: "2026-12-05T10:00:00Z",
      text: "תקן את שגיאת ההתחברות אחרי פקיעת הסיסמה"
    };
    const chart = {
      askedAt: "2026-12-05T10:05:00Z",
      text: "בנה גרף עמודות לדוח המכירות החודשי"
    };
    const first = judgeTopic({
      prompts: [login],
      basis: undefined,
      label: undefined,
      isForced: false
    });
    const refused = {
      ...first.basis,
      isUnusable: true
    };

    function judge({ prompts, isForced = false }: { prompts: UserPrompt[]; isForced?: boolean }) {
      return judgeTopic({
        prompts,
        basis: refused,
        label: undefined,
        isForced
      });
    }

    const unchanged = judge({ prompts: [login] });
    expect(unchanged.isDue).toBe(false);
    expect(unchanged.basis.isUnusable).toBe(true);
    expect(judge({ prompts: [login, chart] }).isDue).toBe(true);
    expect(
      judge({
        prompts: [login],
        isForced: true
      }).isDue
    ).toBe(true);
  });
});
