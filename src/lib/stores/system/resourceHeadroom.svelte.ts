// Keeping memory and CPU free by asking agents to fan out fewer subagents
// (the rules live in lib/system/headroom/headroom-policy). Every few seconds the
// machine's load is read; while less than the chosen headroom is free, each
// working agent running more subagents than its share is asked to run fewer.
// Unlike usage pacing nothing is held or slowed - the agent is told, in its own
// composer, and the work goes on narrower. It is asked again only after a while
// or for a lower limit, and told when the machine has room again.

import { SvelteMap } from "svelte/reactivity";

import { submitPastedPrompt } from "@/lib/agent/submit-prompt";
import { Command, sendMessage } from "@/lib/ipc/messaging";
import { registerSessionState, SessionStateKey } from "@/lib/session/lifecycle/session-scope";
import {
  isPacingLeading,
  narrowRequest,
  nextPressure,
  NO_PRESSURE,
  ROOM_AGAIN_REQUEST,
  shedShare,
  subagentLimits,
  subagentsToNarrow
} from "@/lib/system/headroom/headroom-policy";
import type { PacingHold, Pressure } from "@/lib/system/headroom/headroom-policy";
import type { AgentSession } from "@/lib/types/agent";
import { HeadroomResource } from "@/lib/types/system-load";
import type { SystemLoad } from "@/lib/types/system-load";
import { afterDelay } from "@/lib/util/async/delay";

const SAMPLE_INTERVAL_MILLISECONDS = 5_000;
/** A narrowing is repeated no sooner than this, while the machine stays short. */
const ASK_AGAIN_MILLISECONDS = 10 * 60_000;
const WHOLE_PERCENT = 100;

let latestLoad = $state<SystemLoad | null>(null);

/** The shortage being answered right now, or null while the machine has room:
 *  what is short, how much is free, and how many agents were asked to run fewer
 *  subagents (none when no agent runs more than its share). */
let shortage = $state<{
  resource: HeadroomResource;
  freePercent: number;
  asked: number;
} | null>(null);

export function currentShortage() {
  return shortage;
}

/** The machine's load as last read - null before the first reading, or while no
 *  headroom is set. */
export function latestSystemLoad() {
  return latestLoad;
}

/** What each session was last told to narrow to, and when. */
const toldBySession = new SvelteMap<
  string,
  {
    limit: number;
    at: number;
  }
>();

registerSessionState({
  key: SessionStateKey.enum.resourceHeadroom,
  state: {
    forget(id) {
      toldBySession.delete(id);
    }
  }
});

/** What the shell supplies. */
export interface ResourceHeadroomHost {
  sessions: () => readonly AgentSession[];
  /** How many agents the session's status row lists, its lead included. */
  listedAgentCount: (id: string) => number;
  isWorking: (id: string) => boolean;
  /** What usage pacing already holds back on a session: headroom follows its
   *  lead there instead of talking over it. */
  pacingHold: (id: string) => PacingHold;
  /** The share of memory / CPU to keep free, or null for no limit. */
  headroom: (resource: HeadroomResource) => number | null;
  announce: (message: string) => void;
}

function freeShare({ load, resource }: { load: SystemLoad; resource: HeadroomResource }) {
  if (resource === HeadroomResource.enum.memory) {
    return WHOLE_PERCENT - load.memoryUsedPercent;
  }

  return load.cpuBusyPercent === null ? null : WHOLE_PERCENT - load.cpuBusyPercent;
}

async function tell({ id, text }: { id: string; text: string }) {
  await submitPastedPrompt({
    id,
    text,
    wait: afterDelay
  });
}

export function createResourceHeadroom(host: ResourceHeadroomHost) {
  const pressures: Record<HeadroomResource, Pressure> = {
    memory: NO_PRESSURE,
    cpu: NO_PRESSURE
  };
  let timer: ReturnType<typeof setInterval> | undefined;

  function tellInBackground(
    requests: {
      id: string;
      text: string;
    }[]
  ) {
    queueMicrotask(async () => await Promise.allSettled(requests.map(tell)));
  }

  function releaseTold() {
    // A session pacing still leads on keeps its narrower limit until pacing lets
    // go - saying "fan out again" now would only meet pacing's refusal.
    const released = [...toldBySession.keys()].filter(id => !isPacingLeading(host.pacingHold(id)));
    for (const id of released) {
      toldBySession.delete(id);
    }

    tellInBackground(
      released
        .filter(id => host.isWorking(id))
        .map(id => ({
          id,
          text: ROOM_AGAIN_REQUEST
        }))
    );
  }

  function narrowSessions({
    resource,
    freePercent,
    headroom
  }: {
    resource: HeadroomResource;
    freePercent: number;
    headroom: number;
  }) {
    const runners = host
      .sessions()
      .filter(session => host.isWorking(session.id) && !isPacingLeading(host.pacingHold(session.id)))
      .map(session => ({
        id: session.id,
        subagents: subagentsToNarrow({
          listed: host.listedAgentCount(session.id),
          hold: host.pacingHold(session.id)
        })
      }));
    const limits = subagentLimits({
      sessions: runners,
      shed: shedShare({
        freePercent,
        headroom
      })
    });
    const now = Date.now();
    const requests: {
      id: string;
      text: string;
    }[] = [];
    for (const [id, limit] of limits) {
      const told = toldBySession.get(id);
      const isDue = told === undefined || limit < told.limit || now - told.at >= ASK_AGAIN_MILLISECONDS;
      if (!isDue) {
        continue;
      }

      toldBySession.set(id, {
        limit,
        at: now
      });
      requests.push({
        id,
        text: narrowRequest({
          resource,
          freePercent,
          limit
        })
      });
    }

    if (requests.length > 0) {
      host.announce(
        `Low on ${resource === HeadroomResource.enum.cpu ? "CPU" : "memory"} - asked ${requests.length === 1 ? "an agent" : `${requests.length} agents`} to run fewer subagents`
      );
    }

    tellInBackground(requests);
  }

  // Bumped by every start and dispose, so a reading that lands after the store
  // was stopped (or restarted) is dropped instead of acting on the sessions.
  let runGeneration = 0;
  let isSampling = false;

  async function sampleOnce() {
    if (isSampling) {
      return;
    }

    isSampling = true;
    try {
      await sample(runGeneration);
    } finally {
      isSampling = false;
    }
  }

  async function sample(generation: number) {
    const isAnyHeadroomSet = HeadroomResource.options.some(resource => host.headroom(resource) !== null);
    if (!isAnyHeadroomSet) {
      latestLoad = null;
      shortage = null;
      pressures.memory = NO_PRESSURE;
      pressures.cpu = NO_PRESSURE;
      releaseTold();
      return;
    }

    let load: SystemLoad;
    try {
      load = await sendMessage(Command.SYSTEM_LOAD);
    } catch (error) {
      console.warn("pade: could not read the machine's load", error);
      return;
    }

    const isStaleRun = generation !== runGeneration;
    if (isStaleRun) {
      return;
    }

    latestLoad = load;
    const shortages = [];
    for (const resource of HeadroomResource.options) {
      const headroom = host.headroom(resource);
      const freePercent = freeShare({
        load,
        resource
      });
      pressures[resource] = nextPressure({
        previous: pressures[resource],
        freePercent,
        headroom
      });

      if (pressures[resource].isShort && headroom !== null && freePercent !== null) {
        shortages.push({
          resource,
          freePercent,
          headroom
        });
      }
    }

    if (shortages.length === 0) {
      shortage = null;
      releaseTold();
      return;
    }

    const [worst] = shortages.toSorted((first, second) => shedShare(second) - shedShare(first));
    if (worst) {
      narrowSessions(worst);
      shortage = {
        resource: worst.resource,
        freePercent: worst.freePercent,
        asked: toldBySession.size
      };
    }
  }

  return {
    /** Start reading the machine's load. */
    start() {
      const isRunning = timer !== undefined;
      if (isRunning) {
        return;
      }

      runGeneration += 1;
      queueMicrotask(sampleOnce);
      timer = setInterval(sampleOnce, SAMPLE_INTERVAL_MILLISECONDS);
    },
    dispose() {
      runGeneration += 1;
      clearInterval(timer);
      timer = undefined;
    }
  };
}
