import { z } from "zod";

const dependencySchema = z.object({
  name: z.string(),
  version: z.string().optional(),
  directory: z.string().optional(),
  removed: z.boolean().optional(),
});

/**
 * What a pull request was opened for. It is kept in the pull request's description, because the next run has to tell Dependabot which updates are already proposed.
 */
const markerSchema = z.object({
  prefix: z.string(),
  packageManager: z.string(),
  directories: z.array(z.string()),
  security: z.boolean(),
  group: z.string().optional(),
  dependencies: z.tuple([dependencySchema], dependencySchema),
});

export type Marker = z.infer<typeof markerSchema>;

const pattern = /<!-- dependabot-anywhere:([A-Za-z0-9+/=]+) -->/g;

/** Encoded so that no dependency name can end the HTML comment it sits in. */
export function writeMarker(marker: Marker): string {
  return `<!-- dependabot-anywhere:${Buffer.from(JSON.stringify(marker)).toString("base64")} -->`;
}

/** Reads a description's marker, or undefined when it has none or more than one. */
export function readMarker(body: string): Marker | undefined {
  const [match, ...others] = body.matchAll(pattern);
  const encoded = match?.[1];
  if (encoded === undefined || others.length > 0) return undefined;
  const result = z
    .string()
    .transform((text, context): unknown => {
      try {
        return JSON.parse(text);
      } catch {
        context.addIssue("not JSON");
        return z.NEVER;
      }
    })
    .pipe(markerSchema)
    .safeParse(Buffer.from(encoded, "base64").toString("utf8"));
  return result.data;
}

/** Removes anything that reads as a marker, so text from an update cannot pose as one. */
export function stripMarkers(body: string): string {
  return body.replaceAll("<!-- dependabot-anywhere:", "");
}
