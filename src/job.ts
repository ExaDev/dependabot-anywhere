import type { UpdateConfig } from "./config.ts";
import type { Marker } from "./marker.ts";

/** Dependabot's own name for each versioning strategy. `lockfile-only` is a separate flag. */
const requirementsStrategies = {
  auto: null,
  increase: "bump_versions",
  "increase-if-necessary": "bump_versions_if_necessary",
  widen: "widen_ranges",
  "lockfile-only": null,
} as const;

/** Package managers that run code from the manifest itself, which Dependabot refuses once a private registry is configured. */
const runsManifestCode = new Set(["bundler", "hex", "pip"]);

export interface OpenPullRequest {
  number: number;
  headRef: string;
  headSha: string;
  marker: Marker;
}

export interface Advisory {
  "dependency-name": string;
  "affected-versions": string[];
  "patched-versions": string[];
  "unaffected-versions": string[];
}

export interface JobContext {
  repository: string;
  private: boolean;
  packageManager: string;
  directories: string[];
  branch: string;
  commit: string;
  /** The entry in `dependabot.yml`, or undefined for a security update nothing there covers. */
  update: UpdateConfig | undefined;
  /** Open pull requests this workflow raised for the same package manager and directories. */
  existing: OpenPullRequest[];
}

/** The parts of a job that depend on what it is for. */
export type JobPurpose =
  | { kind: "version" }
  | { kind: "security"; dependencies: string[]; advisories: Advisory[] }
  | { kind: "refresh"; pullRequest: OpenPullRequest; advisories: Advisory[] };

/** The job definition the Dependabot updater reads. */
export type JobDefinition = Record<string, unknown>;

function existingDependencies(pullRequest: OpenPullRequest): Record<string, unknown>[] {
  return pullRequest.marker.dependencies.map((dependency) => ({
    "dependency-name": dependency.name,
    ...(dependency.version === undefined ? {} : { "dependency-version": dependency.version }),
    ...(dependency.directory === undefined ? {} : { directory: dependency.directory }),
    ...(dependency.removed === true ? { "dependency-removed": true } : {}),
  }));
}

function allowedUpdates(update: UpdateConfig | undefined, security: boolean): object[] {
  const updateType = security ? "security" : "all";
  return (update?.allow ?? [{}]).map((rule) => ({
    // A name on its own allows the dependency wherever it appears; otherwise only direct ones count.
    "dependency-type":
      rule["dependency-type"] ?? (rule["dependency-name"] === undefined ? "direct" : "all"),
    ...(rule["dependency-name"] === undefined
      ? {}
      : { "dependency-name": rule["dependency-name"] }),
    ...(rule["update-types"] === undefined || security
      ? {}
      : { "update-types": rule["update-types"] }),
    "update-type": updateType,
  }));
}

function ignoreConditions(update: UpdateConfig | undefined): object[] {
  return (update?.ignore ?? []).flatMap((rule) => {
    const base = {
      "dependency-name": rule["dependency-name"],
      source: ".github/dependabot.yml",
    };
    const byType =
      rule["update-types"] === undefined ? [] : [{ ...base, "update-types": rule["update-types"] }];
    const byVersion = (rule.versions ?? []).map((version) => ({
      ...base,
      "version-requirement": version,
    }));
    const conditions = [...byType, ...byVersion];
    return conditions.length === 0 ? [{ ...base, "version-requirement": ">= 0" }] : conditions;
  });
}

function dependencyGroups(update: UpdateConfig | undefined): object[] {
  return Object.entries(update?.groups ?? {}).map(
    ([name, { "applies-to": appliesTo, ...rules }]) => ({
      name,
      "applies-to": appliesTo,
      // A group with no rules takes every dependency.
      rules: Object.keys(rules).length === 0 ? { patterns: ["*"] } : rules,
    }),
  );
}

export function buildJob(context: JobContext, purpose: JobPurpose): JobDefinition {
  const { update } = context;
  const security =
    purpose.kind === "security" ||
    (purpose.kind === "refresh" && purpose.pullRequest.marker.security);
  const strategy = update?.["versioning-strategy"] ?? "auto";
  const message = update?.["commit-message"];
  const single = context.existing.filter((pullRequest) => pullRequest.marker.group === undefined);

  return {
    command: security ? "security" : "version",
    "package-manager": context.packageManager,
    "allowed-updates": allowedUpdates(update, security),
    "dependency-groups": dependencyGroups(update),
    ...(purpose.kind === "version" ? {} : { dependencies: dependenciesFor(purpose) }),
    ...(purpose.kind === "refresh" && purpose.pullRequest.marker.group !== undefined
      ? { "dependency-group-to-refresh": purpose.pullRequest.marker.group }
      : {}),
    "existing-pull-requests": single.map((pullRequest) => ({
      "pr-number": pullRequest.number,
      dependencies: existingDependencies(pullRequest),
    })),
    "existing-group-pull-requests": context.existing.flatMap((pullRequest) =>
      pullRequest.marker.group === undefined
        ? []
        : [
            {
              "dependency-group-name": pullRequest.marker.group,
              dependencies: existingDependencies(pullRequest),
            },
          ],
    ),
    "ignore-conditions": ignoreConditions(update),
    "lockfile-only": strategy === "lockfile-only",
    "requirements-update-strategy": requirementsStrategies[strategy],
    "security-advisories": purpose.kind === "version" ? [] : purpose.advisories,
    "security-updates-only": security,
    source: {
      provider: "github",
      repo: context.repository,
      directories: context.directories,
      branch: context.branch,
      commit: context.commit,
      hostname: "github.com",
      "api-endpoint": "https://api.github.com/",
    },
    "update-subdependencies": false,
    "updating-a-pull-request": purpose.kind === "refresh",
    "vendor-dependencies": update?.vendor ?? false,
    "reject-external-code": rejectsExternalCode(context),
    "repo-private": context.private,
    ...(message === undefined
      ? {}
      : {
          "commit-message-options": {
            ...(message.prefix === undefined ? {} : { prefix: message.prefix }),
            ...(message["prefix-development"] === undefined
              ? {}
              : { "prefix-development": message["prefix-development"] }),
            "include-scope": message.include === "scope",
          },
        }),
    ...(update?.cooldown === undefined ? {} : { cooldown: update.cooldown }),
    "exclude-paths": update?.["exclude-paths"] ?? [],
  };
}

function dependenciesFor(purpose: Exclude<JobPurpose, { kind: "version" }>): string[] {
  return purpose.kind === "security"
    ? purpose.dependencies
    : purpose.pullRequest.marker.dependencies.map((dependency) => dependency.name);
}

function rejectsExternalCode({ update, packageManager }: JobContext): boolean {
  const setting = update?.["insecure-external-code-execution"];
  if (setting !== undefined) return setting === "deny";
  return runsManifestCode.has(packageManager) && (update?.registries.length ?? 0) > 0;
}
