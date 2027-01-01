// Shell-owned header for the side panel. Each panel publishes its live count and
// (optionally) a refresh action here; the single header in App's <aside> renders
// them, so there is one header instead of one per panel (DRY - the panels own
// only their scroll body). SoC: cross-component state lives in lib/stores.

interface PanelHeader {
  count: number | null;
  /** The header's icon spins until a refresh that returns a promise settles. */
  refresh: (() => Promise<void> | void) | null;
}

const header = $state<PanelHeader>({
  count: null,
  refresh: null
});

// Which publish the header shows, so a panel's teardown clears only its own.
let owner: symbol | undefined;

/** Publish the active panel's header bits. Return the result from the panel's
 *  `$effect`: the teardown clears the header only while it is still this
 *  publish's, so a panel leaving never wipes the one that replaced it. */
export function setPanelHeader({ count, refresh }: PanelHeader) {
  const own = Symbol("panel header");
  owner = own;
  header.count = count;
  header.refresh = refresh;
  return () => {
    const isStillOwn = owner === own;
    if (!isStillOwn) {
      return;
    }

    owner = undefined;
    header.count = null;
    header.refresh = null;
  };
}

/** The active panel's count, or `null` when it doesn't show one. */
export function panelCount() {
  return header.count;
}

/** The active panel's refresh action, or `null` when it isn't refreshable. */
export function panelRefresh() {
  return header.refresh;
}
