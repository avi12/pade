import { describe, expect, it } from "vitest";

import { createVisiblePathBatch } from "@/lib/stores/workspace/project-rows/visiblePathBatch.svelte";

const PATH = "C:\\work\\app";

describe("createVisiblePathBatch", () => {
  it("keeps the newest load for a path when an older one resolves late", async () => {
    const answers = [Promise.withResolvers<Record<string, string>>(), Promise.withResolvers<Record<string, string>>()];
    let calls = 0;
    const batch = createVisiblePathBatch<string>({
      async load() {
        const answer = answers[calls];
        calls += 1;
        return answer.promise;
      },
      cacheLimit: 8
    });

    const older = batch.refresh(PATH);
    const newer = batch.refresh(PATH);
    answers[1].resolve({ [PATH]: "new" });
    await newer;
    answers[0].resolve({ [PATH]: "old" });

    expect(await older).toBe("new");
    expect(batch.value(PATH)).toBe("new");
  });

  it("drops a batch answer that a newer refresh superseded", async () => {
    const batchAnswer = Promise.withResolvers<Record<string, string>>();
    let calls = 0;
    const batch = createVisiblePathBatch<string>({
      async load() {
        calls += 1;
        return calls === 1 ? batchAnswer.promise : { [PATH]: "refreshed" };
      },
      cacheLimit: 8
    });

    batch.request(PATH);
    await Promise.resolve();
    await batch.refresh(PATH);
    batchAnswer.resolve({ [PATH]: "batched" });
    await batchAnswer.promise;
    await Promise.resolve();

    expect(batch.value(PATH)).toBe("refreshed");
  });
});
