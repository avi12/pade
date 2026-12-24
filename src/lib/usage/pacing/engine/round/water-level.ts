// Max-min fairness for usage pacing - the one home of the level computation.
// Every session on an account may spend up to the same level L: the L at which
// sum(min(load, L)) is what the account may spend, keep × sum(load). A session
// at or under L keeps all it spends; one above it keeps L / load of it. A
// session's load is its own demand plus its subagents'.

/** Shares this close to the whole are rounding, not a cut. */
const WHOLE_SHARE_TOLERANCE = 1e-9;

/** The level `budget` fills the loads to - null when every load fits whole. */
export function waterLevel({ loads, budget }: { loads: readonly number[]; budget: number }) {
  const ascending = loads.toSorted((first, second) => first - second);
  let remaining = Math.max(0, budget);
  for (const [i, load] of ascending.entries()) {
    const share = remaining / (ascending.length - i);
    if (load > share) {
      return share;
    }

    remaining -= load;
  }

  return null;
}

/** The share of its own load each one keeps when the account may spend `keep`
 *  of all of them: 1 for a load at or under the level, level / load above. */
export function keepShares({ loads, keep }: { loads: readonly number[]; keep: number }) {
  let total = 0;
  for (const load of loads) {
    total += load;
  }

  const level = waterLevel({
    loads,
    budget: keep * total
  });
  return loads.map(load => {
    if (level === null || load <= level) {
      return 1;
    }

    const share = level / load;
    return share >= 1 - WHOLE_SHARE_TOLERANCE ? 1 : share;
  });
}
