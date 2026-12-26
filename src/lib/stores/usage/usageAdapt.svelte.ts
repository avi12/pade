// Effort and model steps for usage pacing: an agent on track to run out of usage
// is turned one notch cheaper at a time - its effort one level down (the `effort`
// step), or a cheaper model (the `model` step, lib/model/model-cost) - and back up
// the way it came once it has room to spare. As the window is about to reset it
// goes back to the user's own choice. Each step is remembered per window label,
// so a reload keeps the way back. A choice the user makes in between is theirs:
// pacing touches a session again only while it still runs what pacing set.
// While a session is stepped down its subagents are capped at what it runs, so
// one that names a dearer model of its own can't spend past the step (the
// agent reads the cap at every spawn - agents/running_model/pacing_control,
// through lib/stores/usage/pacingControl).
// A session whose model the user locked (`ModelChoice.isLocked`) keeps it: pacing
// still turns its effort, but never takes a model step or switches it back to
// another model on the way up.
// This module owns the steps and their memory; lib/stores/usage/usagePacing
// decides when to take them, and the app shell supplies the switch itself.

import { SvelteMap } from "svelte/reactivity";

import { windowLabel } from "@/lib/ipc/platform";
import { cheaperModelChoice, lowerEffortChoice, subagentCap } from "@/lib/model/model-cost";
import { bareModel, modelLabel, modelName } from "@/lib/model/model-label";
import { registerSessionState, SessionStateKey } from "@/lib/session/lifecycle/session-scope";
import { sessionModel } from "@/lib/stores/agent/context.svelte";
import { ensureModelOptions, modelOptions } from "@/lib/stores/model/modelOptions.svelte";
import { setControlPart } from "@/lib/stores/usage/pacingControl.svelte";
import { ModelChoice } from "@/lib/types/agent";
import type { AgentSession } from "@/lib/types/agent";
import { PacingControlPartKind, PacingStep } from "@/lib/types/pacing";
import { readStoredJson, writeStoredJson } from "@/lib/util/data/stored-json";
import { z } from "@/lib/zod";

/** One step pacing took: which kind, and what the session ran before it. */
const AdaptStep = z.object({
  step: PacingStep,
  previous: ModelChoice
});

/** A session pacing stepped down to a cheaper effort or model. */
const AdaptedChoice = z.object({
  /** Each step taken, oldest first - the first one's `previous` is the user's
   *  own choice, and stepping back up retraces the rest. */
  trail: z.array(AdaptStep).min(1),
  /** What pacing last set. */
  current: ModelChoice,
  /** As its window is about to reset it goes back to the user's choice. */
  restoreAt: z.number()
});
type AdaptedChoice = z.infer<typeof AdaptedChoice>;

const AdaptedSessions = z.record(z.string(), AdaptedChoice);

function adaptStorageKey() {
  return `pade.usage-adapt:${windowLabel()}`;
}

const adapted = new SvelteMap<string, AdaptedChoice>();

function remember() {
  writeStoredJson({
    key: adaptStorageKey(),
    value: Object.fromEntries(adapted)
  });
}

function setAdapted({ id, choice }: { id: string; choice: AdaptedChoice | null }) {
  if (choice === null) {
    adapted.delete(id);
  } else {
    adapted.set(id, choice);
  }

  remember();
}

registerSessionState({
  key: SessionStateKey.enum.usageAdapt,
  state: {
    forget(id) {
      if (adapted.delete(id)) {
        remember();
      }
    }
  }
});

/** Pacing's record for a session while it still stands - not once the session
 *  runs something else (the user switched model or effort since): a badge
 *  read "Back to Sonnet 5.5 · medium" over a session running Opus 5.5 xhigh.
 *  A session whose model isn't reported yet keeps its record. */
function standingRecord(id: string) {
  const choice = adapted.get(id);
  const isOutrun =
    choice !== undefined &&
    runningChoice(id) !== null &&
    !isStillPacingsChoice({
      id,
      choice
    });
  return isOutrun ? undefined : choice;
}

/** The steps pacing has taken on a session, oldest first (reactive). */
export function adaptedSteps(id: string) {
  return standingRecord(id)?.trail.map(taken => taken.step) ?? [];
}

/** What pacing has the session run now and what it ran before, as a person
 *  reads them - null when pacing hasn't stepped it (reactive). */
export function adaptedChoice(id: string) {
  const choice = standingRecord(id);
  if (choice === undefined) {
    return null;
  }

  return {
    current: describe(choice.current),
    original: describe(choice.trail[0].previous),
    restoreAt: choice.restoreAt
  };
}

/** What the session ran before pacing first stepped it, null when pacing
 *  hasn't (reactive). */
export function originalChoice(id: string) {
  return standingRecord(id)?.trail[0].previous ?? null;
}

/** What the session runs, as its agent last reported it. */
function runningChoice(id: string) {
  const running = sessionModel(id);
  if (running === null) {
    return null;
  }

  return {
    model: running.id,
    effort: running.effort ?? undefined
  } satisfies ModelChoice;
}

/** Whether the user locked the session's model against pacing. */
export function isModelLocked(session: AgentSession) {
  return session.modelChoice?.isLocked === true;
}

/** `choice`, on the session's own model when the user locked it. */
function keepingLockedModel({ session, choice }: { session: AgentSession; choice: ModelChoice }) {
  const lockedModel = runningChoice(session.id)?.model;
  const isPinned = isModelLocked(session) && lockedModel !== undefined;
  if (!isPinned) {
    return choice;
  }

  return {
    ...choice,
    model: lockedModel
  };
}

/** Whether the session still runs what pacing set - the same model, and the
 *  same effort when pacing set one. */
function isStillPacingsChoice({ id, choice }: { id: string; choice: AdaptedChoice }) {
  const running = runningChoice(id);
  const isSameModel = running !== null && bareModel(running.model) === bareModel(choice.current.model ?? "");
  const isSameEffort = choice.current.effort === undefined || running?.effort === choice.current.effort;
  return isSameModel && isSameEffort;
}

/** Cap the session's subagents at `model`, or lift the cap with null. A
 *  session that hasn't started its conversation has no subagents yet. */
async function capSubagents({ session, model }: { session: AgentSession; model: string | null }) {
  const command = session.agent.command;
  await setControlPart({
    target: {
      command,
      conversationId: session.conversationId
    },
    part: {
      part: PacingControlPartKind.enum.cap,
      value:
        model === null
          ? null
          : subagentCap({
              model,
              options: modelOptions(command)
            })
    }
  });
}

function describe(choice: ModelChoice) {
  return modelLabel({
    name: modelName(choice.model ?? ""),
    effort: choice.effort ?? null
  });
}

/** What the app shell provides. */
export interface AdaptHost {
  /** Switch the session to `choice` - the same path a pick from its tab takes. */
  switchModel: (options: { session: AgentSession; choice: ModelChoice }) => Promise<void>;
  /** Tell the user what pacing did. */
  announce: (message: string) => void;
}

export function createUsageAdapter(host: AdaptHost) {
  for (const [id, choice] of Object.entries(
    readStoredJson({
      key: adaptStorageKey(),
      schema: AdaptedSessions
    }) ?? {}
  )) {
    adapted.set(id, choice);
  }

  async function switchTo({ session, choice, why }: { session: AgentSession; choice: ModelChoice; why: string }) {
    host.announce(`${session.agent.label} switched to ${describe(choice)} ${why}`);
    await host.switchModel({
      session,
      choice
    });
  }

  /** The record for a session, dropped - with its subagents' cap - when the
   *  user has chosen since. */
  function pacingRecord(session: AgentSession) {
    const choice = adapted.get(session.id);
    if (choice === undefined) {
      return undefined;
    }

    if (
      !isStillPacingsChoice({
        id: session.id,
        choice
      })
    ) {
      setAdapted({
        id: session.id,
        choice: null
      });
      queueMicrotask(
        async () =>
          await capSubagents({
            session,
            model: null
          })
      );
      return undefined;
    }

    return choice;
  }

  /** The choice one `step` cheaper than what the session runs, or null - never
   *  a model step on a session whose model is locked. */
  function cheaperBy({ step, running, session }: { step: PacingStep; running: ModelChoice; session: AgentSession }) {
    const options = modelOptions(session.agent.command);
    const model = running.model ?? "";
    if (step === PacingStep.enum.effort) {
      return lowerEffortChoice({
        model,
        effort: running.effort ?? null,
        options
      });
    }

    const isModelStepAllowed = step === PacingStep.enum.model && !isModelLocked(session);
    if (isModelStepAllowed) {
      return cheaperModelChoice({
        model,
        options
      });
    }

    return null;
  }

  /** Take one `step` (effort or model) cheaper. Resolves whether it could -
   *  false at the bottom, or before its agent has reported what it runs. */
  async function stepDown({
    session,
    restoreAt,
    step
  }: {
    session: AgentSession;
    restoreAt: number;
    step: PacingStep;
  }) {
    const running = runningChoice(session.id);
    if (running === null) {
      return false;
    }

    await ensureModelOptions(session.agent.command);
    const next = cheaperBy({
      step,
      running,
      session
    });
    if (next === null) {
      return false;
    }

    const record = pacingRecord(session);
    setAdapted({
      id: session.id,
      choice: {
        trail: [
          ...(record?.trail ?? []),
          {
            step,
            previous: running
          }
        ],
        current: next,
        restoreAt: record?.restoreAt ?? restoreAt
      }
    });
    await capSubagents({
      session,
      model: next.model ?? running.model ?? null
    });
    await switchTo({
      session,
      choice: next,
      why: "to stretch its usage to the reset"
    });
    return true;
  }

  /** Step a stepped-down session one notch back up the way it came. Resolves
   *  whether there was a step to undo. */
  async function stepUp(session: AgentSession) {
    const record = pacingRecord(session);
    const last = record?.trail.at(-1);
    if (record === undefined || last === undefined) {
      return false;
    }

    const rest = record.trail.slice(0, -1);
    const isStillSteppedDown = rest.length > 0;
    setAdapted({
      id: session.id,
      choice: isStillSteppedDown
        ? {
            ...record,
            trail: rest,
            current: last.previous
          }
        : null
    });
    const back = keepingLockedModel({
      session,
      choice: last.previous
    });
    await capSubagents({
      session,
      model: isStillSteppedDown ? (back.model ?? null) : null
    });
    await switchTo({
      session,
      choice: back,
      why: "- its usage has room to spare again"
    });
    return true;
  }

  /** Pin pacing's record to the model the session runs now, once the user
   *  locked it: model steps drop out of the way back, effort steps stay. */
  async function keepModel(session: AgentSession) {
    const record = pacingRecord(session);
    const model = runningChoice(session.id)?.model;
    if (record === undefined || model === undefined) {
      return;
    }

    const trail = record.trail
      .filter(taken => taken.step !== PacingStep.enum.model)
      .map(taken => ({
        ...taken,
        previous: {
          ...taken.previous,
          model
        }
      }));
    const isStillSteppedDown = trail.length > 0;
    setAdapted({
      id: session.id,
      choice: isStillSteppedDown
        ? {
            ...record,
            trail
          }
        : null
    });
    await capSubagents({
      session,
      model: isStillSteppedDown ? model : null
    });
  }

  /** Forget pacing's steps on one session without switching it back: it keeps
   *  running what it runs now. Whether pacing's own step was still standing. */
  async function release(session: AgentSession) {
    const isUntouched = pacingRecord(session) !== undefined;
    setAdapted({
      id: session.id,
      choice: null
    });
    await capSubagents({
      session,
      model: null
    });
    return isUntouched;
  }

  /** Put one session back on the user's own choice. */
  async function restoreSession(session: AgentSession) {
    const record = adapted.get(session.id);
    if (record === undefined) {
      return;
    }

    const isUntouched = await release(session);
    if (isUntouched) {
      await switchTo({
        session,
        choice: keepingLockedModel({
          session,
          choice: record.trail[0].previous
        }),
        why: "- back to its own choice"
      });
    }
  }

  /** Put sessions whose window is about to reset back on the user's own choice. */
  async function restore({ sessions, now }: { sessions: readonly AgentSession[]; now: number }) {
    for (const session of sessions) {
      const record = adapted.get(session.id);
      const isDue = record !== undefined && now >= record.restoreAt;
      if (isDue) {
        await restoreSession(session);
      }
    }
  }

  return {
    /** Whether pacing has stepped this session down. */
    isSteppedDown: (id: string) => standingRecord(id) !== undefined,
    /** Drop a record the session has outrun - with its subagents' cap, which
     *  otherwise kept a session the user put back on Opus spawning on Sonnet. */
    dropOutrun(session: AgentSession) {
      const isOutrun = adapted.has(session.id) && standingRecord(session.id) === undefined;
      if (isOutrun) {
        pacingRecord(session);
      }
    },
    stepDown,
    stepUp,
    release,
    keepModel,
    restoreSession,
    restore
  };
}
