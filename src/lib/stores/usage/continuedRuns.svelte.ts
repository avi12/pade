// The sessions pacing leaves alone and charges to the others - runs the user
// continued (with the rhythm that says when they have left one) and handoff
// successors still reading - and what the pacing card says when the continued
// runs alone will not last.

import { SvelteMap } from "svelte/reactivity";

import { Command, sendMessage } from "@/lib/ipc/messaging";
import { readPresence } from "@/lib/stores/usage/presence.svelte";
import type { PacedWindowKind } from "@/lib/types/pacing";
import { continuedRunAt, isStillTheirs, judgeContinuedRun } from "@/lib/usage/pacing/session-control/continued-run";
import type { ContinuedRun } from "@/lib/usage/pacing/session-control/continued-run";
import {
  addGap,
  allowedUnattendedGap,
  EMPTY_RHYTHM,
  Rhythm
} from "@/lib/usage/pacing/session-control/interaction-rhythm";
import { settledValue } from "@/lib/util/async/settled";

const RHYTHM_KEY = "pade.interaction-rhythm";
/** How long a handoff successor works before pacing may step in - ample to
 *  read one handoff doc and take in its goal. */
const HANDOFF_READ_GRACE_MS = 2 * 60_000;

/** A session as its interactions name it: the conversation outlives the tab. */
interface Interacted {
  id: string;
  conversationId?: string | null;
}

/** Handoff successors pacing leaves alone while they read the handoff doc:
 *  null until the session is first seen working, then when the shield ends. */
const shieldedUntil = new SvelteMap<string, number | null>();
const runs = new SvelteMap<string, ContinuedRun>();
/** Sessions prompted and not touched since: when, and how often the user had
 *  been away by then. */
const marks = new SvelteMap<
  string,
  {
    at: number;
    breaks: Promise<number | null>;
  }
>();
const overshoots = new SvelteMap<
  string,
  {
    kind: PacedWindowKind;
    runOutAt: number;
  }
>();
let isUserAway = false;

function storedRhythm() {
  try {
    const parsed = Rhythm.safeParse(JSON.parse(localStorage.getItem(RHYTHM_KEY) ?? "null"));
    return parsed.success ? parsed.data : EMPTY_RHYTHM;
  } catch {
    return EMPTY_RHYTHM;
  }
}

function rhythmKey({ id, conversationId }: Interacted) {
  return conversationId ?? id;
}

/** How often the user has been away since PADE started: unchanged across a gap
 *  means the gap held no sleep, lock or inactivity. */
async function breaksSoFar() {
  return await settledValue<number | null>({
    promise: sendMessage(Command.PRESENCE_BREAKS),
    fallback: null
  });
}

async function closeGap(session: Interacted) {
  const mark = marks.get(session.id);
  if (mark === undefined) {
    return;
  }

  marks.delete(session.id);
  const gap = Date.now() - mark.at;
  const before = await mark.breaks;
  const isUnbroken = before !== null && (await breaksSoFar()) === before;
  if (isUnbroken) {
    // Read afresh: every window adds to the one rhythm.
    const rhythm = addGap({
      rhythm: storedRhythm(),
      key: rhythmKey(session),
      gap
    });
    localStorage.setItem(RHYTHM_KEY, JSON.stringify(rhythm));
  }
}

function renew(id: string) {
  const run = runs.get(id);
  if (run !== undefined) {
    runs.set(id, {
      ...run,
      interactedAt: Date.now()
    });
  }
}

/** The user typed in a session's terminal. */
export async function noteSessionTyping(session: Interacted) {
  renew(session.id);
  await closeGap(session);
}

/** The user sent a session a prompt, or told it to continue. */
export async function noteSessionPrompt(session: Interacted) {
  renew(session.id);
  const closing = closeGap(session);
  marks.set(session.id, {
    at: Date.now(),
    breaks: breaksSoFar()
  });
  await closing;
}

export function startContinuedRun(id: string) {
  runs.set(id, continuedRunAt(Date.now()));
}

export function forgetContinuedRun(id: string) {
  runs.delete(id);
}

export function forgetLeftAlone(id: string) {
  runs.delete(id);
  shieldedUntil.delete(id);
  marks.delete(id);
}

/** Leave a handoff's successor alone until it has read the handoff doc - its
 *  first HANDOFF_READ_GRACE_MS of work, or its first turn if that ends sooner
 *  - so a stop never lands before it knows what it is continuing. */
export function shieldHandoffSuccessor(id: string) {
  shieldedUntil.set(id, null);
}

export function isShieldedNow(id: string) {
  return shieldedUntil.has(id);
}

/** A handoff successor still taking in the handoff doc. */
export function judgeShield({ id, isWorkingNow }: { id: string; isWorkingNow: boolean }) {
  if (!shieldedUntil.has(id)) {
    return false;
  }

  const until = shieldedUntil.get(id) ?? null;
  if (until === null) {
    if (isWorkingNow) {
      shieldedUntil.set(id, Date.now() + HANDOFF_READ_GRACE_MS);
    }

    return true;
  }

  const isShieldOver = !isWorkingNow || Date.now() >= until;
  if (isShieldOver) {
    shieldedUntil.delete(id);
    return false;
  }

  return true;
}

/** No overshoot stands until this scan finds it again. */
export function clearOvershoots() {
  overshoots.clear();
}

function allowedGapOf(session: Interacted) {
  return allowedUnattendedGap({
    rhythm: storedRhythm(),
    key: rhythmKey(session)
  });
}

/** Whether a continued run is still the user's, without judging it. */
export function isRunTheirs(session: Interacted) {
  const run = runs.get(session.id);
  return (
    run !== undefined &&
    isStillTheirs({
      run,
      allowedGap: allowedGapOf(session),
      now: Date.now()
    })
  );
}

/** Judge a session's continued run: whether pacing leaves it alone. */
export function judgeRun({ session, isRunActive }: { session: Interacted; isRunActive: boolean }) {
  const run = runs.get(session.id);
  if (run === undefined) {
    return false;
  }

  const judged = judgeContinuedRun({
    run,
    isRunActive,
    isUserAway,
    allowedGap: allowedGapOf(session),
    now: Date.now()
  });
  if (judged.run === null) {
    runs.delete(session.id);
  } else {
    runs.set(session.id, judged.run);
  }

  return judged.isLeftAlone;
}

/** Ask Windows' verdict once a scan, and only while a continued run could end
 *  on it. An untrusted signal says nothing. */
export async function refreshUserAway() {
  if (runs.size === 0) {
    return;
  }

  const reading = await settledValue({
    promise: readPresence(Date.now()),
    fallback: null
  });
  isUserAway = reading?.isPresent === false;
}

export function noteOvershoot({
  accountKey,
  overshoot
}: {
  accountKey: string;
  overshoot: {
    kind: PacedWindowKind;
    runOutAt: number;
  } | null;
}) {
  if (overshoot === null) {
    overshoots.delete(accountKey);
    return;
  }

  overshoots.set(accountKey, overshoot);
}

/** The limit an account's continued runs alone will run past, and when
 *  (reactive). */
export function overshootOf(accountKey: string) {
  return overshoots.get(accountKey) ?? null;
}
