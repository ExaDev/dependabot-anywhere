import { z } from "zod";
import { ecosystemNames } from "../src/ecosystems.ts";

/** For each ecosystem, the update its image must complete: one of upstream's smoke tests, or a fixture here where upstream has none that proposes a pull request. */
export const suitesSchema = z.record(
  z.enum(ecosystemNames),
  z.union([z.strictObject({ upstream: z.string() }), z.strictObject({ fixture: z.string() })]),
);
