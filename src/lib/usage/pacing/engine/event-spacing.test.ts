import { describe, expect, it } from "vitest";

import { PresenceSignal } from "@/lib/types/presence";
import type { PresenceReading } from "@/lib/types/presence";
import type { SpacingPlan } from "@/lib/types/spacing";
import { CreditsState, UsageWindowKind } from "@/lib/types/usage";
import type { UsageWindow } from "@/lib/types/usage";
import { MINIMUM_SPACED_EVENT_MS, replanned, spacedEventOf, spacedRate } from "@/lib/usage/pacing/engine/event-spacing";
import { isBetweenRests } from "@/lib/usage/pacing/engine/load-shedding";
import { assessPace, slowRestUntil, spacingPlanOf } from "@/lib/usage/pacing/engine/usage-pace";

const NOW = new Date(2026, 9, 15, 12, 0, 0, 0).getTime();
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const EVENT_MS = 2 * HOUR_MS;
const QUARTERS = 4;
/** How often a new usage reading arrives, as the backend caches it. */
const READING_EVERY_MS = 3 * MINUTE_MS;
const BOOST_MULTIPLIER = 1.2;

function perHour(percentage: number) {
  return percentage / HOUR_MS;
}

/** One paced window of a simulated account and what its work costs it. */
interface Simulated {
  kind: typeof UsageWindowKind.enum.session | typeof UsageWindowKind.enum.weekly;
  used: number;
  resetsIn: number;
  burnPerHour: number;
}

const WEEKLY = {
  kind: UsageWindowKind.enum.weekly,
  used: 40,
  resetsIn: 84 * HOUR_MS,
  burnPerHour: 12
} satisfies Simulated;

function usageWindow({ simulated, utilization }: { simulated: Simulated; utilization: number }) {
  return {
    key: simulated.kind,
    kind: simulated.kind,
    label: simulated.kind,
    utilization,
    resetsAt: new Date(NOW + simulated.resetsIn).toISOString(),
    presenceMultiplier: BOOST_MULTIPLIER
  } satisfies UsageWindow;
}

function account(windows: UsageWindow[]) {
  return {
    windows,
    plan: "Max",
    source: "test",
    credits: CreditsState.enum.off
  };
}

function planOf({ simulated, eventMs }: { simulated: Simulated; eventMs: number }) {
  return spacingPlanOf({
    window: usageWindow({
      simulated,
      utilization: simulated.used
    }),
    rate: perHour(simulated.burnPerHour),
    eventEnd: NOW + eventMs,
    now: NOW
  });
}

/** The loop redraws a line the spend fell behind as it samples. */
function redrawn({ plans, shown, now }: { plans: (SpacingPlan | null)[]; shown: number[]; now: number }) {
  return plans.map((plan, i) =>
    plan === null
      ? null
      : replanned({
          plan,
          used: shown[i] ?? 0,
          at: now
        })
  );
}

/** The rest the loop would plan for a working session now, or null while it
 *  goes on working. */
function plannedRest({
  windows,
  plans,
  shown,
  restEndedAt,
  now
}: {
  windows: Simulated[];
  plans: (SpacingPlan | null)[];
  shown: number[];
  restEndedAt: number | null;
  now: number;
}) {
  const binding = assessPace({
    account: account(
      windows.map((simulated, i) => ({
        ...usageWindow({
          simulated,
          utilization: shown[i] ?? 0
        }),
        spacing: plans[i] ?? undefined
      }))
    ),
    now,
    isPaused: false,
    rateOf: window => perHour(windows.find(each => each.kind === window.kind)?.burnPerHour ?? 0)
  });
  const isOverPace =
    binding !== null &&
    !isBetweenRests({
      restEndedAt,
      keep: binding.keep,
      now
    });
  return isOverPace
    ? {
        kind: binding.kind,
        until: slowRestUntil({
          ...binding,
          now
        })
      }
    : null;
}

/** One session with endless work, paced minute by minute as the loop does it:
 *  whole-percent readings every few minutes, a rest when over pace, and its
 *  rhythm's stretch of work after each one. Returns what each window really
 *  spent in each quarter of the event. */
function simulate({
  windows,
  isSpaced,
  idleMs = 0
}: {
  windows: Simulated[];
  isSpaced: boolean;
  /** How long the session has nothing to do at the start. */
  idleMs?: number;
}) {
  const drawn = windows.map(simulated =>
    isSpaced
      ? planOf({
          simulated,
          eventMs: EVENT_MS
        })
      : null
  );
  let plans: (SpacingPlan | null)[] = drawn;
  const used = windows.map(simulated => simulated.used);
  let shown = used.map(Math.floor);
  const quarters = windows.map(() => Array.from({ length: QUARTERS }, () => 0));
  const bindingKinds = new Set<string>();
  let restUntil: number | null = null;
  let restEndedAt: number | null = null;
  let stretches = 0;
  let isPreviouslyWorking = false;

  for (let elapsed = 0; elapsed < EVENT_MS; elapsed += MINUTE_MS) {
    const now = NOW + elapsed;
    if (elapsed % READING_EVERY_MS === 0) {
      shown = used.map(Math.floor);
    }

    if (elapsed < idleMs) {
      continue;
    }

    plans = redrawn({
      plans,
      shown,
      now
    });

    if (restUntil !== null && now >= restUntil) {
      restUntil = null;
      restEndedAt = now;
    }

    const rest: ReturnType<typeof plannedRest> =
      restUntil === null
        ? plannedRest({
            windows,
            plans,
            shown,
            restEndedAt,
            now
          })
        : null;
    if (rest !== null) {
      bindingKinds.add(rest.kind);
      restUntil = rest.until;
    }

    const isWorking = restUntil === null || restUntil <= now;
    if (isWorking && !isPreviouslyWorking) {
      stretches += 1;
    }

    isPreviouslyWorking = isWorking;

    if (!isWorking) {
      continue;
    }

    const quarter = Math.floor((elapsed / EVENT_MS) * QUARTERS);
    for (const [i, simulated] of windows.entries()) {
      const spent = perHour(simulated.burnPerHour) * MINUTE_MS;
      used[i] = (used[i] ?? 0) + spent;
      const row = quarters[i] ?? [];
      row[quarter] = (row[quarter] ?? 0) + spent;
    }
  }

  const totals = quarters.map(row => row.reduce((sum, spent) => sum + spent, 0));
  return {
    quarters,
    totals,
    plans: drawn,
    bindingKinds,
    stretches
  };
}

/** Each quarter's part of what was spent. */
function shares({ quarters, total }: { quarters: number[]; total: number }) {
  return quarters.map(spent => spent / total);
}

describe("spacing work over a calendar event", () => {
  it("spends a two hour event's amount about evenly instead of at its start", () => {
    const spaced = simulate({
      windows: [WEEKLY],
      isSpaced: true
    });
    const amount = spaced.plans[0]?.amount ?? 0;
    const total = spaced.totals[0] ?? 0;
    for (const share of shares({
      quarters: spaced.quarters[0] ?? [],
      total
    })) {
      expect(share).toBeGreaterThan(0.15);
      expect(share).toBeLessThan(0.35);
    }

    expect(total).toBeGreaterThan(amount * 0.75);
    expect(total).toBeLessThan(amount * 1.25);
    expect(spaced.stretches).toBeGreaterThanOrEqual(QUARTERS);
  });

  it("spaces along the five hour window when that one binds", () => {
    const session = {
      kind: UsageWindowKind.enum.session,
      used: 30,
      resetsIn: 3 * HOUR_MS,
      burnPerHour: 60
    } satisfies Simulated;
    const weekly = {
      ...WEEKLY,
      used: 10,
      burnPerHour: 0.5
    };
    const spaced = simulate({
      windows: [session, weekly],
      isSpaced: true
    });
    const total = spaced.totals[0] ?? 0;
    expect([...spaced.bindingKinds]).toEqual([UsageWindowKind.enum.session]);
    // Two of the three hours left to the reset: two thirds of what is left.
    expect(spaced.plans[0]?.amount).toBeCloseTo((70 * 2) / 3);
    expect(total).toBeLessThan((spaced.plans[0]?.amount ?? 0) * 1.25);
    for (const share of shares({
      quarters: spaced.quarters[0] ?? [],
      total
    })) {
      expect(share).toBeGreaterThan(0.1);
      expect(share).toBeLessThan(0.4);
    }

    // Without the line the session's burst allowance lets it all go early.
    const unspaced = simulate({
      windows: [session, weekly],
      isSpaced: false
    });
    expect(unspaced.quarters[0]?.[0]).toBeGreaterThan((spaced.quarters[0]?.[0] ?? 0) * 1.5);
  });

  it("barely spends a nearly exhausted budget", () => {
    const spaced = simulate({
      windows: [
        {
          ...WEEKLY,
          used: 89.8
        }
      ],
      isSpaced: true
    });
    expect(spaced.plans[0]?.amount).toBeLessThanOrEqual(1);
    // At most the one stretch the rhythm cannot cut shorter.
    expect(spaced.totals[0]).toBeLessThanOrEqual(1);
  });

  it("spreads what an idle start left unspent instead of bursting it", () => {
    const session = {
      kind: UsageWindowKind.enum.session,
      used: 30,
      resetsIn: 3 * HOUR_MS,
      burnPerHour: 60
    } satisfies Simulated;
    const idle = simulate({
      windows: [session],
      isSpaced: true,
      idleMs: EVENT_MS / 2
    });
    const amount =
      planOf({
        simulated: session,
        eventMs: EVENT_MS
      })?.amount ?? 0;
    // At most 1.5 times a quarter's even share, plus the one shortest stretch.
    const mostPerQuarter = (amount / QUARTERS) * 1.5 + session.burnPerHour / 12;
    for (const spent of idle.quarters[0] ?? []) {
      expect(spent).toBeLessThanOrEqual(mostPerQuarter);
    }

    expect(idle.totals[0]).toBeLessThan(amount);
  });

  it("never catches up in a burst at the end of a line", () => {
    const plan = planOf({
      simulated: WEEKLY,
      eventMs: EVENT_MS
    });
    expect(plan).not.toBeNull();

    if (plan === null) {
      return;
    }

    const evenRate = plan.amount / EVENT_MS;
    const lastMinute = spacedRate({
      plan,
      used: plan.usedAtPlan,
      at: plan.endsAt - MINUTE_MS
    });
    expect(lastMinute).toBeCloseTo(evenRate * 1.5);
  });

  const away = {
    signal: PresenceSignal.enum.trusted,
    isPresent: false,
    expectedShare: 0.33,
    event: {
      start: NOW,
      end: NOW + EVENT_MS
    }
  } satisfies PresenceReading;

  it("takes only a long enough event the user is away in", () => {
    expect(spacedEventOf(away)).toEqual(away.event);
    const short = {
      ...away,
      event: {
        start: NOW,
        end: NOW + MINIMUM_SPACED_EVENT_MS - MINUTE_MS
      }
    };
    expect(spacedEventOf(short)).toBeNull();
    // Back in the middle of it, or idle by Windows alone.
    expect(
      spacedEventOf({
        ...away,
        isPresent: true
      })
    ).toBeNull();
    expect(
      spacedEventOf({
        ...away,
        event: null
      })
    ).toBeNull();
  });

  it("owes nothing beyond what was really spent once the line is gone", () => {
    const plan = planOf({
      simulated: WEEKLY,
      eventMs: EVENT_MS
    });
    // The event's whole amount spent a quarter of the way in.
    const spentAll = WEEKLY.used + (plan?.amount ?? 0);
    function judged(spacing: UsageWindow["spacing"]) {
      return assessPace({
        account: account([
          {
            ...usageWindow({
              simulated: WEEKLY,
              utilization: spentAll
            }),
            spacing
          }
        ]),
        now: NOW + EVENT_MS / QUARTERS,
        isPaused: false,
        rateOf: () => perHour(WEEKLY.burnPerHour)
      });
    }

    const spaced = judged(plan ?? undefined);
    const back = judged(undefined);
    expect(spaced?.keep).toBe(0);
    expect(spaced?.readyAt).toBeLessThanOrEqual(NOW + EVENT_MS);
    expect(back?.keep).toBeGreaterThan(0);
  });
});
