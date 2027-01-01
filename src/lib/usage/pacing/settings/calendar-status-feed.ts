// Where the calendar field's status comes from: the backend's change events,
// and a read each time the field comes into view. The two must not race, so
// an event always wins over a read that was asked before it arrived, and of
// two reads only the newest lands.
import { Command, EventType, onMessage, sendMessage } from "@/lib/ipc/messaging";
import type { CalendarStatus } from "@/lib/types/calendar";
import { latestOnly } from "@/lib/util/async/latest-only";

/** Follow the calendar status into `onStatus` (and `onChange` for a change
 *  event) until the returned `stop`; `read()` asks for it afresh. */
export function followCalendarStatus({
  onStatus,
  onChange
}: {
  onStatus: (status: CalendarStatus) => void;
  onChange: () => Promise<void>;
}) {
  let changeCount = 0;
  const settleRead = latestOnly();
  const subscription = onMessage(EventType.CALENDAR_STATUS_CHANGED, async ({ data }) => {
    changeCount += 1;
    onStatus(data);
    await onChange();
  });

  async function read() {
    await subscription.ready();
    const changeCountAtAsk = changeCount;
    const answer = await settleRead({
      promise: sendMessage(Command.CALENDAR_STATUS),
      isCurrent: () => changeCount === changeCountAtAsk
    });
    if (answer.isFresh) {
      onStatus(answer.value);
    }
  }

  return {
    read,
    stop: subscription
  };
}
