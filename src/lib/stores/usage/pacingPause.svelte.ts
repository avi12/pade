// Whether usage pacing has paused a session, in the words every surface shows
// it with - the rail's row, its head's count and the pane's status - so a
// paused session never reads as one that finished and waits on you.

import { pacingStatus } from "@/lib/stores/usage/pacingStatus.svelte";
import { spokenTime } from "@/lib/usage/pacing/engine/steps/pacing-policy";

const PAUSED_NOTE = "Paused by usage pacing";
const HELD_NOTE = "Held by usage pacing, using nothing";
const STEP_FINISHING_NOTE = "finishing its step first";

/** A session pacing paused: when it continues on its own, spoken (empty while
 *  it is still finishing its step), and the sentence that says so - null when
 *  pacing hasn't paused it (reactive). */
export function pacingPause(id: string) {
  const status = pacingStatus(id);
  if (status?.isStopped !== true) {
    return null;
  }

  const until =
    status.continuesAt === null
      ? ""
      : spokenTime({
          time: status.continuesAt,
          now: Date.now()
        });
  const paused = status.isHeld ? HELD_NOTE : PAUSED_NOTE;
  const note = until === "" ? `${PAUSED_NOTE} - ${STEP_FINISHING_NOTE}` : `${paused} - continues around ${until}`;
  return {
    until,
    note
  };
}
