import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadOpenedFolders, rememberOpenedFolder } from "@/lib/ide/opened-folders";

const backing = new Map<string, string>();

beforeEach(() => {
  backing.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem(key: string, value: string) {
      backing.set(key, value);
    }
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("folders opened in an editor", () => {
  it("remembers each folder once, the latest last", () => {
    rememberOpenedFolder("C:/code/one");
    rememberOpenedFolder("C:/code/two");
    rememberOpenedFolder("C:/code/one");

    expect(loadOpenedFolders()).toEqual(["C:/code/two", "C:/code/one"]);
  });

  it("keeps only the latest fifty", () => {
    for (let index = 0; index < 60; index += 1) {
      rememberOpenedFolder(`C:/code/${index}`);
    }

    const folders = loadOpenedFolders();

    expect(folders).toHaveLength(50);
    expect(folders[0]).toBe("C:/code/10");
  });
});
