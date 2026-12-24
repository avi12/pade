// The one three-step severity scale every gauge paints with: an account's usage
// limits and an agent's context window alike. The members are also the CSS
// modifier classes (`.warning`, `.critical`); the normal step paints none.

export const Severity = {
  NORMAL: "normal",
  WARNING: "warning",
  CRITICAL: "critical"
} as const;
export type Severity = (typeof Severity)[keyof typeof Severity];
