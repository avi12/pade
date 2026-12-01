import { z } from "@/lib/zod";

/**
 * A type guard from a schema: for a check that only needs to know whether a value fits, and for live objects (xterm
 * internals) used in place, where a parsed copy would lose their identity
 */
function createGuard<Schema extends z.ZodType>(schema: Schema) {
  return (value: unknown): value is z.infer<Schema> => schema.safeParse(value).success;
}

/**
 * Whether a value already of the schema's type also passes its checks (a typed field's text against a length cap or
 * a pattern). Not a type guard: narrowing a `string` to `string` would leave the failing branch `never`
 */
export function createCheck(schema: z.ZodType) {
  return (value: unknown) => schema.safeParse(value).success;
}

/** Text with at least one character: an id, a path, a label. */
export const NonEmptyText = z.string().min(1);

/** Whether a value is a string, as a restored session's saved state should be. */
export const isText = createGuard(z.string());

/** Whether a value is a string with at least one character. */
export const isNonEmptyText = createGuard(NonEmptyText);
