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

const nullable = <T extends z.ZodType>(schema: T) =>
  schema.nullish().transform((value) => value ?? undefined);

const requirementSchema = z.object({
  requirement: nullable(z.string()),
  source: nullable(z.looseObject({ ref: nullable(z.string()), digest: nullable(z.string()) })),
});

const dependencySchema = z.object({
  name: z.string().min(1),
  version: nullable(z.string()),
  "previous-version": nullable(z.string()),
  requirements: nullable(z.array(requirementSchema)),
  "previous-requirements": nullable(z.array(requirementSchema)),
  directory: nullable(z.string()),
  removed: nullable(z.boolean()),
});

const fileSchema = z.object({
  name: z.string().min(1),
  directory: z.string(),
  content: nullable(z.string()),
  content_encoding: nullable(z.string()),
  deleted: nullable(z.boolean()),
  operation: nullable(z.string()),
  type: nullable(z.string()),
  mode: nullable(z.string()),
  symlink_target: nullable(z.string()),
});

const change = {
  "base-commit-sha": z.string(),
  "updated-dependency-files": z.array(fileSchema).min(1),
  "pr-title": z.string().min(1),
  "pr-body": nullable(z.string()),
  "commit-message": z.string().min(1),
};

export const createSchema = z.object({
  ...change,
  dependencies: z.array(dependencySchema).min(1),
  "dependency-group": nullable(z.looseObject({ name: z.string().min(1) })),
});

export const updateSchema = z.object({
  ...change,
  "dependency-names": z.array(z.string()).min(1),
});

export const closeSchema = z.object({
  "dependency-names": z.array(z.string()),
  reason: z.string(),
});

export const errorSchema = z.object({
  "error-type": z.string(),
  "error-details": z.unknown(),
});

export type UpdatedDependency = z.infer<typeof dependencySchema>;
export type UpdatedFile = z.infer<typeof fileSchema>;

/** The events the publish job acts on or reports. The rest are not passed to it. */
export const publishedEvents = new Set([
  "create_pull_request",
  "update_pull_request",
  "close_pull_request",
  "record_update_job_error",
  "record_update_job_unknown_error",
]);

/**
 * What Dependabot calls an error but is an ordinary answer. The updater exits with a failure after any of these.
 *
 * `notice` means there is nothing to do; `warning` means no update can fix the alert, so a later run would say the same.
 */
const expectedReports: Partial<Record<string, "notice" | "warning">> = {
  pull_request_exists_for_latest_version: "notice",
  pull_request_exists_for_security_update: "notice",
  security_update_not_needed: "notice",
  all_versions_ignored: "notice",
  security_update_not_possible: "warning",
  security_update_not_found: "warning",
  security_update_dependency_not_found: "warning",
};

/** How serious a reported error is. Anything not known to be ordinary is an error. */
export function reportLevel(errorType: string): "notice" | "warning" | "error" {
  return expectedReports[errorType] ?? "error";
}

/** Whether ordinary reports explain why the updater exited with a failure. */
export function onlyExpectedReports(events: readonly EventLine[]): boolean {
  const reports = events.filter((event) => event.type.startsWith("record_update_job_"));
  return (
    reports.length > 0 &&
    reports.every((event) => {
      const report = errorSchema.safeParse(event.data);
      return report.success && reportLevel(report.data["error-type"]) !== "error";
    })
  );
}
