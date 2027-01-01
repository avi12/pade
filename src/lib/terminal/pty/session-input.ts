// The one owner of what PADE itself types into a session's PTY. Every automated
// write (a pasted request, a "continue", an interrupt chord, a sent selection)
// runs through one serial queue per session, so two of them never interleave
// their bytes or their Enter retries. The bytes go through the pane's own
// writer once it registers one, so they also queue behind the user's typing
// and any input the pane is holding; until then they go straight to the PTY.

import { Command, sendMessage } from "@/lib/ipc/messaging";
import { createKeyedSerialQueue } from "@/lib/util/async/serial-queue";

/** Writes bytes into one session's PTY. */
export type SessionWrite = (data: string) => Promise<unknown>;

const paneWriters = new Map<string, SessionWrite>();
const enqueue = createKeyedSerialQueue<string>();

/** Hand the pane's serialised writer to the owner, so automated input shares
 *  its order with the user's keys. Returns the unregister; it only removes this
 *  writer, never one a remounted pane registered since. */
export function registerSessionWriter({ id, write }: { id: string; write: SessionWrite }) {
  paneWriters.set(id, write);

  return function unregister() {
    const isStillOurs = paneWriters.get(id) === write;
    if (isStillOurs) {
      paneWriters.delete(id);
    }
  };
}

async function writeNow({ id, data }: { id: string; data: string }) {
  const paneWrite = paneWriters.get(id);
  if (paneWrite) {
    await paneWrite(data);
    return;
  }

  await sendMessage(Command.PTY_WRITE, {
    id,
    data
  });
}

/** Run `operation` with the session's input to itself: no other automated
 *  write starts until it settles. Never call this again from inside
 *  `operation` for the same session - it would wait on itself. */
export async function withSessionInput<T>({
  id,
  operation
}: {
  id: string;
  operation: (write: SessionWrite) => Promise<T>;
}) {
  return await enqueue({
    key: id,
    operation: async () =>
      await operation(
        async data =>
          await writeNow({
            id,
            data
          })
      )
  });
}

/** Type `data` into the session as one automated write, in turn. */
export async function writeToSession({ id, data }: { id: string; data: string }) {
  await withSessionInput({
    id,
    operation: async write => await write(data)
  });
}
