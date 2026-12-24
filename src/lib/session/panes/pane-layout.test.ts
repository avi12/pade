import { describe, expect, it } from "vitest";

import {
  layoutWithoutPane,
  layoutWithoutSession,
  layoutWithoutSessions,
  paneAtPoint,
  paneIdsAfterSplit,
  sessionsAfterReorder,
  wrappedIndex
} from "@/lib/session/panes/pane-layout";
import { DropSide } from "@/lib/ui/drag/reorder/reorder-order";
import type { AgentSession } from "@/lib/types/agent";

const CLAUDE = {
  id: "claude",
  label: "Claude Code",
  command: "claude",
  reordersBidi: true
};

function session(id: string) {
  return {
    id,
    agent: CLAUDE,
    project: "C:\\repositories\\pade",
    conversationId: `conversation-${id}`
  };
}

function ids(sessions: AgentSession[]) {
  return sessions.map(each => each.id);
}

function rectangle({ left, width }: { left: number; width: number }) {
  return {
    left,
    right: left + width,
    top: 0,
    bottom: 100,
    width
  };
}

describe("paneAtPoint", () => {
  const panes = [
    {
      id: "a",
      rectangle: rectangle({
        left: 0,
        width: 100
      })
    },
    {
      id: "b",
      rectangle: rectangle({
        left: 100,
        width: 100
      })
    }
  ];

  it("finds the pane under the pointer and the half it is over", () => {
    expect(
      paneAtPoint({
        panes,
        x: 120,
        y: 50
      })
    ).toEqual({
      id: "b",
      side: DropSide.LEFT
    });
    expect(
      paneAtPoint({
        panes,
        x: 80,
        y: 50
      })
    ).toEqual({
      id: "a",
      side: DropSide.RIGHT
    });
  });

  it("misses outside every pane", () => {
    expect(
      paneAtPoint({
        panes,
        x: 50,
        y: 150
      })
    ).toBeNull();
  });

  it("never targets a collapsed pane", () => {
    expect(
      paneAtPoint({
        panes: [
          {
            id: "a",
            rectangle: rectangle({
              left: 0,
              width: 0
            })
          }
        ],
        x: 0,
        y: 50
      })
    ).toBeNull();
  });
});

describe("paneIdsAfterSplit", () => {
  it("inserts a new pane on the dropped side", () => {
    expect(
      paneIdsAfterSplit({
        paneIds: ["a", "b"],
        draggedId: "c",
        targetId: "a",
        side: DropSide.RIGHT
      })
    ).toEqual(["a", "c", "b"]);
  });

  it("moves a pane that is already shown", () => {
    expect(
      paneIdsAfterSplit({
        paneIds: ["a", "b", "c"],
        draggedId: "a",
        targetId: "c",
        side: DropSide.RIGHT
      })
    ).toEqual(["b", "c", "a"]);
  });
});

describe("sessionsAfterReorder", () => {
  it("reorders the visible prefix and leaves the overflow tail put", () => {
    const sessions = ["a", "b", "c", "d"].map(session);
    expect(
      ids(
        sessionsAfterReorder({
          sessions,
          orderedIds: ["b", "a"]
        })
      )
    ).toEqual(["b", "a", "c", "d"]);
  });
});

describe("wrappedIndex", () => {
  it("wraps at both ends", () => {
    expect(
      wrappedIndex({
        index: 2,
        delta: 1,
        count: 3
      })
    ).toBe(0);
    expect(
      wrappedIndex({
        index: 0,
        delta: -1,
        count: 3
      })
    ).toBe(2);
  });
});

describe("layoutWithoutPane", () => {
  it("hands the active pane to the last one still shown", () => {
    expect(
      layoutWithoutPane({
        layout: {
          sessions: ["a", "b", "c"].map(session),
          paneIds: ["a", "b", "c"],
          activeId: "b"
        },
        id: "b"
      })
    ).toMatchObject({
      paneIds: ["a", "c"],
      activeId: "c"
    });
  });
});

describe("layoutWithoutSession", () => {
  it("falls back to the last tab and shows it when the split empties", () => {
    const layout = layoutWithoutSession({
      layout: {
        sessions: ["a", "b"].map(session),
        paneIds: ["b"],
        activeId: "b"
      },
      id: "b"
    });
    expect(ids(layout.sessions)).toEqual(["a"]);
    expect(layout.paneIds).toEqual(["a"]);
    expect(layout.activeId).toBe("a");
  });

  it("hands the front to the leaving session's own project while it has another", () => {
    const layout = layoutWithoutSession({
      layout: {
        sessions: [
          session("a"),
          {
            ...session("other"),
            project: "C:\\repositories\\poll"
          },
          session("b")
        ],
        paneIds: ["b"],
        activeId: "b"
      },
      id: "b"
    });
    expect(layout.activeId).toBe("a");
  });

  it("keeps the active session when another one goes", () => {
    const layout = layoutWithoutSession({
      layout: {
        sessions: ["a", "b"].map(session),
        paneIds: ["a", "b"],
        activeId: "a"
      },
      id: "b"
    });
    expect(layout.paneIds).toEqual(["a"]);
    expect(layout.activeId).toBe("a");
  });

  it("empties out when the last session goes", () => {
    expect(
      layoutWithoutSession({
        layout: {
          sessions: [session("a")],
          paneIds: ["a"],
          activeId: "a"
        },
        id: "a"
      })
    ).toEqual({
      sessions: [],
      paneIds: [],
      activeId: null
    });
  });
});

describe("layoutWithoutSessions", () => {
  it("drops every listed session and shows the last remaining tab", () => {
    const layout = layoutWithoutSessions({
      layout: {
        sessions: ["a", "b", "c"].map(session),
        paneIds: ["b", "c"],
        activeId: "c"
      },
      ids: new Set(["b", "c"])
    });
    expect(ids(layout.sessions)).toEqual(["a"]);
    expect(layout.paneIds).toEqual(["a"]);
    expect(layout.activeId).toBe("a");
  });

  it("brings another project's newest session to the front once a whole project leaves", () => {
    function inProject({ id, project }: { id: string; project: string }) {
      return {
        ...session(id),
        project
      };
    }

    const layout = layoutWithoutSessions({
      layout: {
        sessions: [
          inProject({
            id: "older",
            project: "C:\\repositories\\other"
          }),
          inProject({
            id: "newer",
            project: "C:\\repositories\\other"
          }),
          inProject({
            id: "temp-1",
            project: "C:\\workspaces\\temp"
          }),
          inProject({
            id: "temp-2",
            project: "C:\\workspaces\\temp"
          })
        ],
        paneIds: ["temp-2"],
        activeId: "temp-2"
      },
      ids: new Set(["temp-1", "temp-2"])
    });
    expect(layout.activeId).toBe("newer");
    expect(layout.paneIds).toEqual(["newer"]);
  });
});
