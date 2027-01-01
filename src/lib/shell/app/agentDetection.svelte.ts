import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
import { realAgents as toRealAgents } from "@/lib/types/agent";
import type { Agent } from "@/lib/types/agent";
import { settledValue } from "@/lib/util/async/settled";

// Agent detection runs a subprocess per agent, so cap how long the boot waits
// on it - a stall must never freeze the splash. An empty list just routes to
// onboarding, and the backend's broadcast fills it in shortly after.
const BOOT_DETECT_TIMEOUT_MS = 6_000;

/** The installed agents, read from the backend's one cached detection and kept
 *  fresh by its broadcast, so no window probes on its own. */
export function createAgentDetection() {
  let agents = $state<Agent[]>([]);
  // Agents excluding the always-present shell fallback - this count decides
  // whether we auto-launch or onboard.
  const realAgents = $derived(toRealAgents(agents));
  // Detection order is the registry's priority order, so the first real agent
  // is the best installed one; the shell fallback carries otherwise.
  const bestAgent = $derived(realAgents[0] ?? agents[0]);
  // The one writer of `agents`: every source (the boot detection, a redetect,
  // the backend broadcast) goes through `adopt`, and an answer asked for
  // before some newer write landed is dropped rather than applied over it.
  let writeCount = 0;
  function adopt(next: Agent[]) {
    writeCount += 1;
    agents = next;
  }

  async function adoptUnlessSuperseded(request: Promise<Agent[]>) {
    const writesAtRequest = writeCount;
    const next = await request;
    const isSuperseded = writeCount !== writesAtRequest;
    if (isSuperseded) {
      return;
    }

    adopt(next);
  }

  async function bootBudgetElapsed() {
    await new Promise<void>(resolve => {
      setTimeout(resolve, BOOT_DETECT_TIMEOUT_MS);
    });
  }

  // Detection is best-effort: a rejection or a stall both leave the list as
  // it is rather than blocking the routing that follows. A detection that
  // outlasts the budget still lands once it answers, unless something newer
  // was written first.
  async function detectWithinBootBudget() {
    const detection = adoptUnlessSuperseded(
      settledValue({
        promise: sendMessage(Command.AGENTS_DETECT),
        fallback: []
      })
    );
    await Promise.race([detection, bootBudgetElapsed()]);
  }

  // Ask the backend to probe again, so the picker reflects an agent the user
  // just installed or removed - fired when the app becomes visible again (they
  // switched back from installing one). Detection spawns a process per agent,
  // so it must stay off the drag path: page visibility never changes while
  // dragging a window that stays on screen, unlike window focus which a
  // title-bar drag churns and lagged. A changed list also reaches every other
  // window through the broadcast. Best-effort and never rejecting, so a
  // transient failure keeps the agents already on screen.
  async function redetectAgents() {
    await adoptUnlessSuperseded(
      settledValue({
        promise: sendMessage(Command.AGENTS_REDETECT),
        fallback: agents
      })
    );
  }

  $effect(() =>
    onMessage(EventType.AGENTS_DETECTED, ({ data }) => {
      adopt(data);
    })
  );

  return {
    get agents() {
      return agents;
    },
    get realAgents() {
      return realAgents;
    },
    get bestAgent() {
      return bestAgent;
    },
    detectWithinBootBudget,
    redetectAgents
  };
}

export type AgentDetection = ReturnType<typeof createAgentDetection>;
