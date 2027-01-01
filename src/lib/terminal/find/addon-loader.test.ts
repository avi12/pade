import { describe, expect, it, vi } from "vitest";

import { createAddonLoader } from "@/lib/terminal/find/addon-loader";

function deferredAddon() {
  const addon = { dispose: vi.fn() };
  let finish: ((value: typeof addon | undefined) => void) | undefined;
  const build = vi.fn(
    async () =>
      await new Promise<typeof addon | undefined>(resolve => {
        finish = resolve;
      })
  );
  return {
    addon,
    build,
    finish: (value: typeof addon | undefined) => finish?.(value)
  };
}

describe("createAddonLoader", () => {
  it("shares one load between callers that ask while it is in flight", async () => {
    const { addon, build, finish } = deferredAddon();
    const loader = createAddonLoader(build);
    const first = loader.load();
    const second = loader.load();
    finish(addon);

    expect(await first).toBe(addon);
    expect(await second).toBe(addon);
    expect(build).toHaveBeenCalledTimes(1);
    expect(loader.current).toBe(addon);
  });

  it("disposes an addon that finishes loading after its owner is gone", async () => {
    const { addon, build, finish } = deferredAddon();
    const loader = createAddonLoader(build);
    const loading = loader.load();
    loader.dispose();
    finish(addon);

    expect(await loading).toBeUndefined();
    expect(addon.dispose).toHaveBeenCalledTimes(1);
    expect(loader.current).toBeUndefined();
  });

  it("tries again after a load that yielded nothing", async () => {
    const { addon, build, finish } = deferredAddon();
    const loader = createAddonLoader(build);
    const empty = loader.load();
    finish(undefined);
    expect(await empty).toBeUndefined();

    const retried = loader.load();
    finish(addon);
    expect(await retried).toBe(addon);
    expect(build).toHaveBeenCalledTimes(2);
  });
});
