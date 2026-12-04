// The load-shedding fixture: cost weights, shed fractions, water levels and the
// rest and step checks a round makes.

import { costWeight, hasCoveringStep, isBetweenRests, shedFraction } from "@/lib/usage/pacing/engine/load-shedding";
import { keepShares } from "@/lib/usage/pacing/engine/water-level";

import { between, MINUTE, NOW, pick, random } from "./fixture-primitives";

const MODELS = [
  "claude-haiku-5-5",
  "claude-sonnet-5-5",
  "claude-opus-5-5[1m]",
  "claude-fable-5-1",
  "anthropic/claude-opus-5",
  "gpt-5.6-sol",
  "gpt-5-mini",
  "mystery-model"
];

const EFFORTS = [undefined, "minimal", "low", "medium", "high", "xhigh", "max", "HIGH", "turbo"];

const LADDERS: string[][] = [[], ["low", "high"]];

function costWeightCases() {
  return MODELS.flatMap(model =>
    EFFORTS.flatMap(effort =>
      LADDERS.map(ladder => ({
        model,
        effort: effort ?? null,
        ladder,
        expected: costWeight({
          model,
          effort,
          ladder
        })
      }))
    )
  );
}

const LEVEL_CASE_COUNT = 30;

/** Keep shares from past empty to room to spare. */
const KEEP_SHARES = [-0.5, 0, 0.05, 0.3, 0.6, 0.95, 1, 1.7];

const SAVINGS = [0, 0.2, 0.5, 1];

const STEP_SHEDS = [null, 0.1, 0.5, 0.9];

/** How long ago a last rest ended, null for none - either side of a stretch. */
const REST_ENDED_MINUTES_AGO = [null, 0, 1, 4, 5, 6, 30, 200];

const REST_KEEPS = [0.05, 0.5, 0.95];

function shedFractionCases() {
  return KEEP_SHARES.map(keep => ({
    keep,
    expected: shedFraction(keep)
  }));
}

function keepSharesCases() {
  return Array.from({ length: LEVEL_CASE_COUNT }, () => {
    const loads = Array.from({ length: Math.floor(random() * 6) }, () =>
      between({
        low: 0,
        high: 60,
        step: 0.5
      })
    );
    const keep = pick(KEEP_SHARES);
    return {
      loads,
      keep,
      expected: keepShares({
        loads,
        keep
      })
    };
  });
}

function hasCoveringStepCases() {
  return SAVINGS.flatMap(effortSaving =>
    SAVINGS.flatMap(modelSaving =>
      STEP_SHEDS.map(shed => ({
        effortSaving,
        modelSaving,
        shed,
        expected: hasCoveringStep({
          effortSaving,
          modelSaving,
          shed
        })
      }))
    )
  );
}

function isBetweenRestsCases() {
  return REST_ENDED_MINUTES_AGO.flatMap(minutesAgo =>
    REST_KEEPS.map(keep => {
      const restEndedAt = minutesAgo === null ? null : NOW - minutesAgo * MINUTE;
      return {
        restEndedAt,
        keep,
        now: NOW,
        expected: isBetweenRests({
          restEndedAt,
          keep,
          now: NOW
        })
      };
    })
  );
}

export function loadSheddingFixture() {
  return {
    costWeight: costWeightCases(),
    shedFraction: shedFractionCases(),
    keepShares: keepSharesCases(),
    hasCoveringStep: hasCoveringStepCases(),
    isBetweenRests: isBetweenRestsCases()
  };
}
