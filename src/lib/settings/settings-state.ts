/** Overwrite `target` in place with exactly `fresh`'s keys, so an optional key
 *  the fresh copy dropped doesn't survive on the reactive original. */
export function replaceRecord<T extends object>({ target, fresh }: { target: T; fresh: T }) {
  function isKeyOfTarget(key: string): key is Extract<keyof T, string> {
    return key in target;
  }

  for (const key of Object.keys(target)) {
    if (isKeyOfTarget(key)) {
      delete target[key];
    }
  }
  Object.assign(target, fresh);
}

/** Adopt responses only in request order: a response to an older request that
 *  lands after a newer one has been adopted is dropped rather than rolling the
 *  state back. */
export function createVersionedAdopter<T>({ adopt }: { adopt: (fresh: T) => void }) {
  let nextVersion = 0;
  let adoptedVersion = 0;

  return {
    begin() {
      nextVersion += 1;
      return nextVersion;
    },
    adopt({ fresh, version }: { fresh: T; version: number }) {
      if (version < adoptedVersion) {
        return false;
      }

      adoptedVersion = version;
      adopt(fresh);
      return true;
    }
  };
}
