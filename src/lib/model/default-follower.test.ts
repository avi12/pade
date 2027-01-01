import { describe, expect, it } from "vitest";

import { createDefaultFollower } from "@/lib/model/default-follower";
import type { AgentSession } from "@/lib/types/agent";

const session: AgentSession = {
  id: "one",
  project: "C:/work",
  agent: {
    id: "claude",
    label: "Claude Code",
    command: "claude",
    reordersBidi: false
  }
};
const sessions = [session];
const opus = { model: "opus" };
const sonnet = { model: "sonnet" };

describe("createDefaultFollower", () => {
  it("leaves a session seen for the first time alone", () => {
    const follow = createDefaultFollower();

    expect(
      follow({
        sessions,
        prefs: {
          agentModelGlobal: {
            claude: opus
          }
        }
      })
    ).toEqual([]);
  });

  it("switches a running session when every workspace's default changes", () => {
    const follow = createDefaultFollower();
    follow({
      sessions,
      prefs: {}
    });

    expect(
      follow({
        sessions,
        prefs: {
          agentModelGlobal: {
            claude: opus
          }
        }
      })
    ).toEqual([
      {
        session,
        choice: opus
      }
    ]);
  });

  it("skips a session whose workspace has its own pick", () => {
    const follow = createDefaultFollower();
    const agentModelProjects = {
      "C:/work": {
        claude: sonnet
      }
    };
    follow({
      sessions,
      prefs: {
        agentModelProjects
      }
    });

    expect(
      follow({
        sessions,
        prefs: {
          agentModelProjects,
          agentModelGlobal: {
            claude: opus
          }
        }
      })
    ).toEqual([]);
  });

  it("keeps a session as it is when the default is cleared", () => {
    const follow = createDefaultFollower();
    follow({
      sessions,
      prefs: {
        agentModelGlobal: {
          claude: opus
        }
      }
    });

    expect(
      follow({
        sessions,
        prefs: {}
      })
    ).toEqual([]);
  });

  it("forgets a closed session, so an id seen again counts as new", () => {
    const follow = createDefaultFollower();
    follow({
      sessions,
      prefs: {}
    });
    follow({
      sessions: [],
      prefs: {}
    });

    expect(
      follow({
        sessions,
        prefs: {
          agentModelGlobal: {
            claude: sonnet
          }
        }
      })
    ).toEqual([]);
  });
});
