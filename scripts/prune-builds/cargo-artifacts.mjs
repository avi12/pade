// What in one cargo profile dir (`target/debug`, ...) no build will read again.
// Layout: `build/<package>/<hash>/{fingerprint,out}` per unit and
// `incremental/<crate>-<hash>/s-<session>/`. Older cargos wrote `.fingerprint/`,
// `deps/` and `build/<package>-<hash>/` instead.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { Category, KEPT_INCREMENTAL, KEPT_UNITS, LEGACY_IDLE_MILLISECONDS } from "./layout.mjs";

const LEGACY_UNIT = /-[\da-f]{16}$/;
const UNIT_HASH = /^[\da-f]{16}$/;
const RETIRED_OUTPUT = /^(lib)?(p?ade)_lib\.(lib|dll|dll\.exp|dll\.lib|pdb)$/;
const SESSION_PREFIX = "s-";
const UNFINISHED_SESSION = "-working";
const ROOT_PACKAGE = "pade";

function entries(directory) {
  return existsSync(directory) ? readdirSync(directory, { withFileTypes: true }) : [];
}

function directoryNames(directory) {
  return entries(directory)
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name);
}

function modifiedAt(path) {
  return existsSync(path) ? statSync(path).mtimeMs : 0;
}

/** Every item past the `kept` newest of its group. */
export function pastNewest({ items, kept }) {
  const groups = Map.groupBy(items, item => item.group);
  return [...groups.values()].flatMap(group =>
    group.toSorted((left, right) => right.builtAt - left.builtAt).slice(kept)
  );
}

/** What makes two units successive builds of one thing. Run-script units carry
 *  no source path, so a dependency's are told apart by what they depend on;
 *  workspace members change that with every version, so theirs are not. */
export function unitGroup({ packageName, kind, fingerprint, isMember }) {
  const { profile, features, path, deps = [] } = fingerprint;
  const isTellingByDependencies = path === 0 && !isMember;
  const dependencies = isTellingByDependencies ? deps.map(([id]) => id) : [];
  return JSON.stringify([packageName, kind, profile, features, path, dependencies]);
}

function readUnit({ directory, packageName, isMember }) {
  const fingerprintDirectory = join(directory, "fingerprint");
  const json = entries(fingerprintDirectory).find(entry => entry.name.endsWith(".json"));
  if (!json) {
    return null;
  }

  const kind = json.name.slice(0, -".json".length);
  const fingerprint = JSON.parse(readFileSync(join(fingerprintDirectory, json.name), "utf8"));
  const builtAt = modifiedAt(join(fingerprintDirectory, "invoked.timestamp")) || modifiedAt(directory);
  return {
    path: directory,
    builtAt,
    group: unitGroup({
      packageName,
      kind,
      fingerprint,
      isMember
    })
  };
}

function staleUnits({ profile, sourceDirectory }) {
  const build = join(profile, "build");
  const units = [];
  for (const packageName of directoryNames(build)) {
    if (LEGACY_UNIT.test(packageName)) {
      continue;
    }

    const isMember = packageName === ROOT_PACKAGE || existsSync(join(sourceDirectory, packageName, "Cargo.toml"));
    for (const hash of directoryNames(join(build, packageName)).filter(name => UNIT_HASH.test(name))) {
      const unit = readUnit({
        directory: join(build, packageName, hash),
        packageName,
        isMember
      });
      if (unit) {
        units.push(unit);
      }
    }
  }

  return pastNewest({
    items: units,
    kept: KEPT_UNITS
  }).map(unit => unit.path);
}

/** Sessions of one incremental dir that a newer finished one replaces. */
export function supersededSessions(sessions) {
  const newestFirst = sessions.toSorted((left, right) => right.builtAt - left.builtAt);
  const current = newestFirst.find(session => !session.name.endsWith(UNFINISHED_SESSION)) ?? newestFirst[0];
  return newestFirst.filter(session => session !== current);
}

function oldIncremental(profile) {
  const incremental = join(profile, "incremental");
  const crates = directoryNames(incremental).map(name => {
    const path = join(incremental, name);
    const sessions = directoryNames(path)
      .filter(session => session.startsWith(SESSION_PREFIX))
      .map(session => ({
        name: session,
        builtAt: modifiedAt(join(path, session))
      }));
    return {
      path,
      sessions,
      group: name.slice(0, name.lastIndexOf("-")),
      builtAt: Math.max(modifiedAt(path), ...sessions.map(session => session.builtAt))
    };
  });
  const dropped = new Set(
    pastNewest({
      items: crates,
      kept: KEPT_INCREMENTAL
    })
  );
  const sessions = crates
    .filter(crate => !dropped.has(crate))
    .flatMap(crate => supersededSessions(crate.sessions).map(session => join(crate.path, session.name)));
  return [...[...dropped].map(crate => crate.path), ...sessions];
}

function legacyFiles({ profile, now }) {
  function isIdle(path) {
    return now - modifiedAt(path) > LEGACY_IDLE_MILLISECONDS;
  }

  const retired = entries(profile)
    .filter(entry => entry.isFile() && RETIRED_OUTPUT.test(entry.name))
    .map(entry => join(profile, entry.name))
    .filter(path => isIdle(path));

  const build = join(profile, "build");
  const packageNames = directoryNames(build);
  const isNewLayout = packageNames.some(name => !LEGACY_UNIT.test(name));
  if (!isNewLayout) {
    return retired;
  }

  const oldUnits = packageNames.filter(name => LEGACY_UNIT.test(name)).map(name => join(build, name));
  const folders = [join(profile, ".fingerprint"), join(profile, "deps")].filter(path => existsSync(path));
  const legacy = [...folders, ...oldUnits];
  // One toolchain wrote them all, so one recent write keeps them all.
  const isAbandoned = legacy.every(path => isIdle(path));
  return isAbandoned ? [...legacy, ...retired] : retired;
}

/** The paths to remove from one profile dir, by category. */
export function planProfile({ profile, sourceDirectory, now = Date.now() }) {
  const plan = [
    {
      category: Category.staleUnits,
      paths: staleUnits({
        profile,
        sourceDirectory
      })
    },
    {
      category: Category.incremental,
      paths: oldIncremental(profile)
    },
    {
      category: Category.legacy,
      paths: legacyFiles({
        profile,
        now
      })
    }
  ];
  return plan.filter(({ paths }) => paths.length > 0);
}
