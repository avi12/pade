// What a caught value says, read without trusting its shape.
import { z } from "zod";

const nodeErrorSchema = z.looseObject({ code: z.string() });

/** The `code` of an error Node threw (`ENOENT`, `ESRCH`), or `undefined` for anything else. */
export function nodeErrorCode(error: unknown) {
  const parsed = nodeErrorSchema.safeParse(error);
  return parsed.success ? parsed.data.code : undefined;
}

/** An error's message, or the value as text: for a line that already says where it happened. */
export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
