import { describe, expect, it } from "vitest";

import { createPtyStream, PARKED_CHARACTERS_CAP } from "@/lib/terminal/pty/pty-stream";
import type { PtyChunk } from "@/lib/types/terminal";

function chunk(seq: number) {
  return {
    id: "session",
    data: `chunk ${seq} · שלום`,
    seq
  } satisfies PtyChunk;
}

describe("createPtyStream", () => {
  it("parks live chunks until the replay, then writes only the newer ones in order", () => {
    const consumed: number[] = [];
    const stream = createPtyStream(({ seq }) => consumed.push(seq));

    stream.accept(chunk(4));
    stream.accept(chunk(5));
    stream.accept(chunk(6));
    expect(consumed).toEqual([]);

    stream.goLive(4);
    expect(consumed).toEqual([5, 6]);
  });

  it("writes live chunks straight through once replayed", () => {
    const consumed: string[] = [];
    const stream = createPtyStream(({ data }) => consumed.push(data));

    stream.goLive(0);
    stream.accept(chunk(1));
    stream.accept(chunk(2));
    expect(consumed).toEqual([chunk(1).data, chunk(2).data]);
  });

  it("never writes a parked chunk twice", () => {
    const consumed: number[] = [];
    const stream = createPtyStream(({ seq }) => consumed.push(seq));

    stream.accept(chunk(1));
    stream.goLive(0);
    stream.accept(chunk(2));
    expect(consumed).toEqual([1, 2]);
  });
  it("writes everything parked when no history could be read", () => {
    const consumed: number[] = [];
    const stream = createPtyStream(({ seq }) => consumed.push(seq));

    stream.accept(chunk(1));
    stream.accept(chunk(2));
    stream.goLiveWithoutHistory();
    stream.accept(chunk(3));
    expect(consumed).toEqual([1, 2, 3]);
  });

  it("holds no more than the cap while the replay is out, dropping the oldest", () => {
    const consumed: number[] = [];
    const stream = createPtyStream(({ seq }) => consumed.push(seq));
    const half = "x".repeat(PARKED_CHARACTERS_CAP / 2);

    for (const seq of [1, 2, 3]) {
      stream.accept({
        id: "session",
        data: half,
        seq
      });
    }

    stream.goLive(0);
    expect(consumed).toEqual([2, 3]);
  });
});
