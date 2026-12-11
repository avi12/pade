// Single authoritative home for the numeric bounds of user preferences. Both the
// zod schema that validates the persisted value (lib/types/settings) and the UI that lets
// the user change it (the Config font-size stepper, the side-panel drag/clamp in WorkspaceScreen)
// read these - so a bound can never say one thing in the schema and another in
// the control. Kept as a plain leaf module (no runes, no type imports) so the
// schema in lib/types/settings can import it without a cycle.

/** Side-panel width (Feed/Git/Tasks/Config) in pixels. Default matches the design
 *  mockup's `panelW:380` and its double-click reset. */
export const SIDE_PANEL_DEFAULT_WIDTH = 380;
/** Smallest usable side-panel width. */
export const SIDE_PANEL_MINIMUM_WIDTH = 280;
/** Hard upper bound the persisted drag target is validated against. */
export const SIDE_PANEL_MAXIMUM_WIDTH = 1200;
/** The live layout additionally caps the panel at this fraction of the window so
 *  the terminal is never swallowed - the ceiling the keyboard clamp and the CSS
 *  clamp both enforce. */
export const SIDE_PANEL_MAXIMUM_FRACTION = 0.6;

/** The share of the machine's memory or CPU a resource headroom keeps free. */
export const MINIMUM_HEADROOM_PERCENTAGE = 5;
export const MAXIMUM_HEADROOM_PERCENTAGE = 60;
export const DEFAULT_RAM_HEADROOM_PERCENTAGE = 15;
export const DEFAULT_CPU_HEADROOM_PERCENTAGE = 20;

/** UI + terminal zoom factor. Absent pref = 1.0. */
export const UI_SCALE_MINIMUM = 0.85;
export const UI_SCALE_MAXIMUM = 1.3;
export const UI_SCALE_STEP = 0.05;
