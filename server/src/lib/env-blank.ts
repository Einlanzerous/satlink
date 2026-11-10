// Blank-tolerant env schemas.
//
// docker-compose expands `FOO=${FOO}` to `FOO=` (an empty string) when the value is
// absent from its .env, and a Docker `ARG` that is declared but never passed is the
// same blank. A blank var is not an unset one, and treating it as configured has
// crash-looped services in this estate (switchyard SWY-172, SWY-224).
//
// The rule is about the default, not the type, and every var in env.ts is one of:
//
//   has a `.default()`     -> `blankAsDefault`  blank falls through to the default
//   optional, no default   -> `blankAsUnset`    blank becomes undefined
//   genuinely required     -> NEITHER           blank must fail boot, loudly
//
// Kept apart from env.ts so the three cases are unit-testable by importing this
// module alone.

import { z } from "zod";

const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

/** An optional var with no default: blank or whitespace-only parses to `undefined`. */
export const blankAsUnset = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess(blankToUndefined, schema.optional());

/**
 * A var that carries its own `.default()`: blank falls through to it, exactly as
 * unset does. Only blank is forgiven; `"abc"` for a number still fails boot. A bare
 * `z.string().default(..)` would accept `""` and use it, which is the silent case.
 */
export const blankAsDefault = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess(blankToUndefined, schema);
