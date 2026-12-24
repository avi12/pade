// How long a run the user continued stays theirs, left alone by pacing - pure.
// It ends for good when the run goes quiet. Until then it goes back on the
// regular rest schedule once the user is away (Windows' trusted verdict) or has
// left that session longer than their rhythm allows (`interaction-rhythm`);
// touching the session again makes it theirs again.

export interface ContinuedRun {
  /** Seen working: until then a quiet agent is one not yet started. */
  isUnderway: boolean;
  /** When the user last touched the session; null once they went away. */
  interactedAt: number | null;
}

export function continuedRunAt(now: number) {
  return {
    isUnderway: false,
    interactedAt: now
  } satisfies ContinuedRun;
}

/** Whether the run is still the user's to run unslowed. */
export function isStillTheirs({
  run,
  allowedGap,
  now
}: {
  run: ContinuedRun;
  /** How long it may go untouched; null for no limit. */
  allowedGap: number | null;
  now: number;
}) {
  return run.interactedAt !== null && (allowedGap === null || now - run.interactedAt <= allowedGap);
}

/** The run as this look leaves it (null once over) and whether pacing leaves it
 *  alone. */
export function judgeContinuedRun({
  run,
  isRunActive,
  isUserAway,
  allowedGap,
  now
}: {
  run: ContinuedRun;
  /** Its turn or its background work is running. */
  isRunActive: boolean;
  isUserAway: boolean;
  allowedGap: number | null;
  now: number;
}) {
  const isOver = !isRunActive && run.isUnderway;
  if (isOver) {
    return {
      run: null,
      isLeftAlone: false
    };
  }

  const next: ContinuedRun = {
    isUnderway: run.isUnderway || isRunActive,
    interactedAt: isUserAway ? null : run.interactedAt
  };
  return {
    run: next,
    isLeftAlone: isStillTheirs({
      run: next,
      allowedGap,
      now
    })
  };
}
