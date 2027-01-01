import { describe, expect, it } from "vitest";

import { latestOnly, latestOnlyByKey } from "@/lib/util/async/latest-only";

const FAILURE = "boom";
const STALE = { isFresh: false };

describe("latestOnly", () => {
  it("passes a fresh value through", async () => {
    const settle = latestOnly();
    const answer = settle({
      promise: Promise.resolve(1),
      isCurrent: () => true
    });
    await expect(answer).resolves.toEqual({
      isFresh: true,
      value: 1
    });
  });

  it("drops an answer superseded by a newer call", async () => {
    const settle = latestOnly();
    const older = Promise.withResolvers<number>();
    const first = settle({
      promise: older.promise,
      isCurrent: () => true
    });
    await settle({
      promise: Promise.resolve(2),
      isCurrent: () => true
    });
    older.resolve(1);
    await expect(first).resolves.toEqual(STALE);
  });

  it("drops an answer whose subject is no longer current", async () => {
    const settle = latestOnly();
    const answer = settle({
      promise: Promise.resolve(1),
      isCurrent: () => false
    });
    await expect(answer).resolves.toEqual(STALE);
  });

  it("rethrows a fresh failure and swallows a stale one", async () => {
    const settle = latestOnly();
    const freshFailure = settle({
      promise: Promise.reject(new Error(FAILURE)),
      isCurrent: () => true
    });
    await expect(freshFailure).rejects.toThrow(FAILURE);
    const staleFailure = settle({
      promise: Promise.reject(new Error(FAILURE)),
      isCurrent: () => false
    });
    await expect(staleFailure).resolves.toEqual(STALE);
  });
});

describe("latestOnlyByKey", () => {
  it("drops a late answer for the same key but keeps another key's", async () => {
    const settle = latestOnlyByKey<string>();
    const older = Promise.withResolvers<string>();
    const olderAnswer = settle({
      key: "a",
      promise: older.promise,
      isCurrent: () => true
    });
    const newerAnswer = settle({
      key: "a",
      promise: Promise.resolve("newer"),
      isCurrent: () => true
    });
    const otherAnswer = settle({
      key: "b",
      promise: Promise.resolve("other"),
      isCurrent: () => true
    });
    older.resolve("older");

    await expect(olderAnswer).resolves.toEqual({ isFresh: false });
    await expect(newerAnswer).resolves.toEqual({
      isFresh: true,
      value: "newer"
    });
    await expect(otherAnswer).resolves.toEqual({
      isFresh: true,
      value: "other"
    });
  });
});
