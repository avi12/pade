// Loads a terminal addon at most once at a time. Every caller while a load is in
// flight shares it, so early keystrokes never build a second addon; a load that
// finishes after the owner has gone is disposed instead of kept. A load that
// yields nothing (no terminal yet, or it failed) can be tried again.

interface Disposable {
  dispose: () => void;
}

export function createAddonLoader<Addon extends Disposable>(build: () => Promise<Addon | undefined>) {
  let loaded: Addon | undefined;
  let loading: Promise<Addon | undefined> | undefined;
  let isDisposed = false;

  async function loadOnce() {
    const addon = await build();
    if (isDisposed) {
      addon?.dispose();
      return undefined;
    }

    loaded = addon;

    if (!addon) {
      loading = undefined;
    }

    return addon;
  }

  return {
    get current() {
      return loaded;
    },
    async load() {
      if (isDisposed) {
        return undefined;
      }

      loading ??= loadOnce();
      return await loading;
    },
    dispose() {
      isDisposed = true;
      loaded?.dispose();
      loaded = undefined;
    }
  };
}
