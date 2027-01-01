// Until the session's history has been replayed the live chunks are only parked,
// not written: the PTY may already be running and the terminal is empty, so
// writing them now would paint the tail of a conversation whose beginning is
// missing. Each chunk carries its position in the stream, so once the history is
// in, the ones it already contains can be dropped and the rest written in order.
// The parked output is bounded: past the cap the oldest chunks go first, as the
// history read after them holds them anyway.

import type { PtyChunk } from "@/lib/types/terminal";

/** The most output, in UTF-16 code units, held back while the replay is out. */
export const PARKED_CHARACTERS_CAP = 4_000_000;

export function createPtyStream(consume: (chunk: PtyChunk) => void) {
  let pendingChunks: PtyChunk[] = [];
  let iFirstPending = 0;
  let pendingCharacters = 0;
  let isReplayed = false;

  function dropOldestPastCap() {
    while (pendingCharacters > PARKED_CHARACTERS_CAP && iFirstPending < pendingChunks.length) {
      pendingCharacters -= pendingChunks[iFirstPending]?.data.length ?? 0;
      iFirstPending += 1;
    }

    const isMostlyDropped = iFirstPending * 2 > pendingChunks.length;
    if (isMostlyDropped) {
      pendingChunks = pendingChunks.slice(iFirstPending);
      iFirstPending = 0;
    }
  }

  function releaseParked(isNewerThanHistory: (chunk: PtyChunk) => boolean) {
    const parked = pendingChunks.slice(iFirstPending);
    pendingChunks = [];
    iFirstPending = 0;
    pendingCharacters = 0;
    isReplayed = true;
    for (const chunk of parked) {
      if (isNewerThanHistory(chunk)) {
        consume(chunk);
      }
    }
  }

  return {
    /** A live chunk of this session's output. */
    accept(chunk: PtyChunk) {
      if (isReplayed) {
        consume(chunk);
        return;
      }

      pendingChunks.push(chunk);
      pendingCharacters += chunk.data.length;
      dropOldestPastCap();
    },
    /** The history is in, authoritative up to `seq`: anything at or below it is
     *  already painted, so only the newer parked chunks still go in - in order,
     *  and before any further live chunk. */
    goLive(seq: number) {
      releaseParked(chunk => chunk.seq > seq);
    },
    /** No history could be read: everything parked goes in as it came. */
    goLiveWithoutHistory() {
      releaseParked(() => true);
    }
  };
}
