import { z } from "zod";

/**
 * One line of the Dependabot CLI's standard output: a call the updater made to the Dependabot API.
 *
 * The updater runs third-party package code, which can make the same calls, so nothing in an event is trusted.
 */
const eventLineSchema = z.object({ type: z.string(), data: z.unknown() });

export type EventLine = z.infer<typeof eventLineSchema>;

/** Parses the CLI's standard output. Throws on any line that is not an event. */
export function parseEventLines(text: string): EventLine[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => eventLineSchema.parse(JSON.parse(line)));
}
