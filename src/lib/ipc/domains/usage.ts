import { NO_REPLY } from "@/lib/ipc/domains/no-reply";
import { PresenceReading } from "@/lib/types/presence";
import { AccountReading, LimitReset, LimitResetOutcome, Usage } from "@/lib/types/usage";
import { z } from "@/lib/zod";

export const USAGE_COMMANDS = {
  USAGE_GET: "usage_get",
  USAGE_ACCOUNT_AGENT: "usage_account_agent",
  LIMIT_RESET_OFFERS: "limit_reset_offers",
  LIMIT_RESET_CLAIM: "limit_reset_claim",
  PRESENCE_READING: "presence_reading",
  PRESENCE_USER_INPUT: "presence_user_input",
  PRESENCE_BREAKS: "presence_breaks"
} as const;

export interface UsageCommandProtocol {
  [USAGE_COMMANDS.USAGE_GET]: (data: { agent: string }) => Usage | null;
  /** Live usage windows for one agent, read from its vendor's own usage
   *  endpoint with the locally-stored token (or the agent's own CLI), and why
   *  there is no reading when the latest ask brought none. */
  [USAGE_COMMANDS.USAGE_ACCOUNT_AGENT]: (data: { agent: string; shouldForceRefresh: boolean }) => AccountReading;
  /** The free usage-limit resets Claude's account can spend now, one per
   *  kind (the server's next kind first) - empty when it holds none. */
  [USAGE_COMMANDS.LIMIT_RESET_OFFERS]: () => LimitReset[];
  /** Spend one grant's reset: clears the limits it covers. Cannot be undone. */
  [USAGE_COMMANDS.LIMIT_RESET_CLAIM]: (data: { grantId: string }) => LimitResetOutcome;
  /** Whether the user is here, and the share of the time until `until` (epoch
   *  ms) they are expected to be - or why Windows' signal isn't believed. */
  [USAGE_COMMANDS.PRESENCE_READING]: (data: { until: number; shortestAbsence: number }) => PresenceReading;
  /** The user typed or clicked in this window. */
  [USAGE_COMMANDS.PRESENCE_USER_INPUT]: () => void;
  /** How often the user has been away (asleep, locked, inactive) since PADE
   *  started - unchanged across a gap that held none. */
  [USAGE_COMMANDS.PRESENCE_BREAKS]: () => number;
}

export const USAGE_RESPONSE_SCHEMAS = {
  [USAGE_COMMANDS.USAGE_GET]: Usage.nullable(),
  [USAGE_COMMANDS.USAGE_ACCOUNT_AGENT]: AccountReading,
  [USAGE_COMMANDS.LIMIT_RESET_OFFERS]: z.array(LimitReset),
  [USAGE_COMMANDS.LIMIT_RESET_CLAIM]: LimitResetOutcome,
  [USAGE_COMMANDS.PRESENCE_READING]: PresenceReading,
  [USAGE_COMMANDS.PRESENCE_USER_INPUT]: NO_REPLY,
  [USAGE_COMMANDS.PRESENCE_BREAKS]: z.number()
} satisfies { [Key in keyof UsageCommandProtocol]: z.ZodType<ReturnType<UsageCommandProtocol[Key]>> };
