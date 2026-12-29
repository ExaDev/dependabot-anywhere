import { parse } from "yaml";
import { z } from "zod";
import { ecosystemNames } from "./ecosystems.ts";

const strings = z.array(z.string());
const days = z.number().int().nonnegative();
const updateTypes = z.array(
  z.enum([
    "version-update:semver-major",
    "version-update:semver-minor",
    "version-update:semver-patch",
  ]),
);

const scheduleSchema = z.object({
  interval: z.enum(["daily", "weekly", "monthly", "quarterly", "semiannually", "yearly", "cron"]),
  day: z
    .enum(["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"])
    .default("monday"),
  time: z.string().optional(),
  timezone: z.string().default("Etc/UTC"),
  cronjob: z.string().optional(),
});

const updateSchema = z
  .object({
    "package-ecosystem": z.enum(ecosystemNames),
    directory: z.string().optional(),
    directories: strings.nonempty().optional(),
    schedule: scheduleSchema,
    allow: z
      .array(
        z.object({
          "dependency-name": z.string().optional(),
          "dependency-type": z
            .enum(["direct", "indirect", "all", "production", "development"])
            .optional(),
          "update-types": updateTypes.optional(),
        }),
      )
      .optional(),
    ignore: z
      .array(
        z.object({
          "dependency-name": z.string().default("*"),
          versions: z.union([z.string().transform((version) => [version]), strings]).optional(),
          "update-types": updateTypes.optional(),
        }),
      )
      .default([]),
    groups: z
      .record(
        z.string(),
        z.object({
          "applies-to": z.enum(["version-updates", "security-updates"]).default("version-updates"),
          "dependency-type": z.enum(["development", "production"]).optional(),
          "group-by": z.literal("dependency-name").optional(),
          patterns: strings.optional(),
          "exclude-patterns": strings.optional(),
          "update-types": z.array(z.enum(["major", "minor", "patch"])).optional(),
        }),
      )
      .default({}),
    cooldown: z
      .object({
        "default-days": days.optional(),
        "semver-major-days": days.optional(),
        "semver-minor-days": days.optional(),
        "semver-patch-days": days.optional(),
        include: strings.optional(),
        exclude: strings.optional(),
      })
      .optional(),
    "commit-message": z
      .object({
        prefix: z.string().optional(),
        "prefix-development": z.string().optional(),
        include: z.literal("scope").optional(),
      })
      .optional(),
    "versioning-strategy": z
      .enum(["auto", "increase", "increase-if-necessary", "lockfile-only", "widen"])
      .default("auto"),
    "exclude-paths": strings.optional(),
    "insecure-external-code-execution": z.enum(["allow", "deny"]).optional(),
    vendor: z.boolean().default(false),
    registries: z.union([z.literal("*"), strings]).default([]),
    "target-branch": z.string().optional(),
    "rebase-strategy": z.enum(["auto", "disabled"]).default("auto"),
    "open-pull-requests-limit": z.number().int().nonnegative().default(5),
    "pull-request-branch-name": z
      .object({
        separator: z.enum(["-", "_", "/"]).default("/"),
        "max-length": z.number().int().min(20).max(244).default(100),
      })
      .prefault({}),
    labels: strings.optional(),
    assignees: strings.default([]),
    milestone: z.number().int().positive().optional(),
  })
  .refine((update) => (update.directory === undefined) !== (update.directories === undefined), {
    error: "set either directory or directories",
  });

const registrySchema = z.looseObject({ type: z.string() });

const configSchema = z.object({
  version: z.literal(2),
  registries: z.record(z.string(), registrySchema).default({}),
  updates: z.array(updateSchema),
});

export type UpdateConfig = z.infer<typeof updateSchema>;
export type Schedule = z.infer<typeof scheduleSchema>;
export type Config = z.infer<typeof configSchema>;

/** Options that would change which pull requests appear, so leaving them out quietly would mislead. */
const unsupportedSchema = z.object({
  "multi-ecosystem-groups": z
    .never({
      error: "multi-ecosystem-groups is not supported: use one group per ecosystem",
    })
    .optional(),
});

const rawSchema = z.object({
  updates: z.array(z.record(z.string(), z.unknown())).default([]),
});

/**
 * Parses a repository's `dependabot.yml`.
 *
 * Returns the options it does not act on as warnings, and throws on an invalid file or on an option that cannot be left out safely.
 */
export function parseConfig(
  text: string,
  path = ".github/dependabot.yml",
): { config: Config; warnings: string[] } {
  const document: unknown = parse(text, { merge: true });
  unsupportedSchema.parse(document);
  const known = new Set(Object.keys(updateSchema.shape));
  const warnings = rawSchema.parse(document).updates.flatMap((update, index) =>
    Object.keys(update)
      .filter((key) => !known.has(key))
      .map((key) => `updates[${index}].${key} in ${path} has no effect here`),
  );
  return { config: configSchema.parse(document), warnings };
}

/** An entry's directories, each with a leading slash and no trailing one. */
export function directoriesOf(update: UpdateConfig): string[] {
  return (update.directories ?? [update.directory ?? "/"]).map(normaliseDirectory);
}

export function normaliseDirectory(directory: string): string {
  return `/${directory
    .split("/")
    .filter((part) => part !== "" && part !== ".")
    .join("/")}`;
}

const defaultFiles = [".github/dependabot.yml", ".github/dependabot.yaml"];

/**
 * Finds and parses a repository's configuration.
 *
 * `read` returns a file's text, or undefined when there is no such file. Returns undefined when the repository has no configuration, but throws when `file` names one that is missing, because its version updates would otherwise stop without a word.
 */
export async function loadConfig(
  read: (path: string) => Promise<string | undefined>,
  file: string | undefined,
): Promise<{ config: Config; warnings: string[] } | undefined> {
  for (const path of file === undefined ? defaultFiles : [file]) {
    const text = await read(path);
    if (text !== undefined) return parseConfig(text, path);
  }
  if (file !== undefined) throw new Error(`There is no ${file} on the default branch`);
  return undefined;
}
