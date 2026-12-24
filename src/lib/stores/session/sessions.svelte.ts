// Shared session-status store (SoC: cross-component state lives in lib/stores).
// The Terminal owns the truth about a PTY's liveness (idle detection etc.) and
// publishes it here; the top-bar tabs read it to show a per-session status dot,
// and a deliberate leave awaits `whenSessionIdle` so nothing mid-flight is
// severed. A SvelteMap keeps reads reactive across components.

import { SvelteMap } from "svelte/reactivity";

import { registerSessionState, SessionStateKey } from "@/lib/session/lifecycle/session-scope";
import { createSettleWaiters } from "@/lib/stores/session/settle-waiters";
import { SessionStatus } from "@/lib/types/agent";

const statuses = new SvelteMap<string, SessionStatus>();

// Pending `whenSessionIdle` resolvers, settled the moment the session's status
// turns idle (or the session is dropped).
const idleWaiters = createSettleWaiters();
// Pending `whenSessionStarted` resolvers, settled once the agent is past starting up.
const startWaiters = createSettleWaiters();

/** Publish the status of a session (called by its Terminal). */
export function setSessionStatus({ id, status }: { id: string; status: SessionStatus }) {
  statuses.set(id, status);

  if (status !== SessionStatus.enum.starting) {
    startWaiters.settleAll(id);
  }

  if (isIdleStatus(status)) {
    idleWaiters.settleAll(id);
  }
}

/** Resolve once the agent has started up and takes input (or the session is
 *  dropped): what is typed before then never reaches it. */
export function whenSessionStarted(id: string) {
  const isStarting = sessionStatus(id) === SessionStatus.enum.starting;
  if (!isStarting) {
    return Promise.resolve();
  }

  return new Promise<void>(settle => {
    startWaiters.add({
      id,
      settle
    });
  });
}

/** Read a session's status (reactive) - defaults to `starting` until known. */
export function sessionStatus(id: string) {
  return statuses.get(id) ?? SessionStatus.enum.starting;
}

/** Forget a session's status when its tab closes. A gone session has nothing
 *  left to sever, so any idle waiter on it settles too. */
export function dropSessionStatus(id: string) {
  statuses.delete(id);
  idleWaiters.settleAll(id);
  startWaiters.settleAll(id);
}

registerSessionState({
  key: SessionStateKey.enum.status,
  state: {
    forget: dropSessionStatus
  }
});

function isIdleStatus(status: SessionStatus) {
  return status === SessionStatus.enum.ready || status === SessionStatus.enum.exited;
}

/** Is the session at an idle prompt (or already gone)? `ready` is the real idle
 *  signal - the Terminal's output-quiet detector - never child-process counting,
 *  which mis-reads persistent MCP servers as work in flight. */
export function isSessionIdle(id: string) {
  return isIdleStatus(sessionStatus(id));
}

/** Resolve once the session reaches an idle prompt, exits, or is dropped - the
 *  graceful-leave gate: a deliberate leave (project switch, back to the picker)
 *  waits here before killing, so no mid-flight work is severed. `timeoutMs`
 *  caps the wait so a wedged agent can never trap the user on the way out; omit
 *  it when the waiter has nothing to give up for (the deferred agent re-theme,
 *  which simply has no business acting while a turn is in flight) - the session
 *  ending settles it either way. */
export function whenSessionIdle({ id, timeoutMs }: { id: string; timeoutMs?: number }) {
  if (isSessionIdle(id)) {
    return Promise.resolve();
  }

  return new Promise<void>(resolve => {
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            idleWaiters.remove({
              id,
              settle
            });
            resolve();
          }, timeoutMs);

    function settle() {
      clearTimeout(timer);
      resolve();
    }

    idleWaiters.add({
      id,
      settle
    });
  });
}
