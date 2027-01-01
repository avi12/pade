// A poll that runs one pass at a time: the next pass is armed only once the
// one before it has finished, a second arm while a pass runs is a no-op, and
// nothing runs or re-arms once it is disposed. A pass checks `isDisposed()`
// after its own waits, so an answer that lands after the owner went away is
// never acted on.

/** Poll `run` every `intervalMs`, one pass at a time, until `dispose()`. */
export function createPollLoop({ run, intervalMs }: { run: () => Promise<void>; intervalMs: number }) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isRunning = false;
  let isDisposed = false;

  async function tick() {
    timer = undefined;

    if (isDisposed) {
      return;
    }

    isRunning = true;
    try {
      await run();
    } finally {
      isRunning = false;
    }

    schedule();
  }

  /** Arm the next pass, unless one is armed or running, or the loop is over. */
  function schedule() {
    const isIdle = !isDisposed && !isRunning && timer === undefined;
    if (isIdle) {
      timer = setTimeout(tick, intervalMs);
    }
  }

  return {
    schedule,
    isDisposed: () => isDisposed,
    dispose() {
      isDisposed = true;
      clearTimeout(timer);
      timer = undefined;
    }
  };
}
