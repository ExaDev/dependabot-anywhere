import { gunzipSync, gzipSync } from "node:zlib";
import { z } from "zod";
import type { VulnerableDependency } from "./alerts.ts";
import { directoriesOf, type Config, type UpdateConfig } from "./config.ts";
import { ecosystemByName, ecosystemNames, ecosystems, type EcosystemName } from "./ecosystems.ts";
import { buildJob, type Advisory, type JobPurpose, type OpenPullRequest } from "./job.ts";
import { sameDirectory } from "./paths.ts";
import { isDue } from "./schedule.ts";

const plannedJobSchema = z.object({
  id: z.string(),
  kind: z.enum(["version", "security", "refresh"]),
  security: z.boolean(),
  directories: z.tuple([z.string()], z.string()),
  /** The open pull request a refresh is for. */
  pullRequest: z.number().optional(),
  definition: z.looseObject({}),
});

const planEntrySchema = z.object({
  id: z.string(),
  ecosystem: z.enum(ecosystemNames),
  packageManager: z.string(),
  targetBranch: z.string(),
  commit: z.string(),
  settings: z.object({
    separator: z.string(),
    maxLength: z.number(),
    labels: z.array(z.string()).optional(),
    assignees: z.array(z.string()),
    milestone: z.number().optional(),
    versionLimit: z.number(),
  }),
  registries: z.array(z.record(z.string(), z.unknown())),
  jobs: z.array(plannedJobSchema),
});

const planSchema = z.object({
  repository: z.string(),
  prefix: z.string(),
  entries: z.array(planEntrySchema),
});

export type PlannedJob = z.infer<typeof plannedJobSchema>;
export type PlanEntry = z.infer<typeof planEntrySchema>;
export type Plan = z.infer<typeof planSchema>;

export interface PullRequestState extends OpenPullRequest {
  base: string;
  /** Whether the base branch has changed a file the pull request also changes. */
  outdated: boolean;
}

export interface PlanInput {
  repository: string;
  private: boolean;
  defaultBranch: string;
  prefix: string;
  config: Config;
  /** The head commit of each branch the configuration targets, and of the default branch. */
  commits: Record<string, string>;
  vulnerable: VulnerableDependency[];
  pullRequests: PullRequestState[];
  /** When set, version updates run only for the entries due that day. */
  scheduledAt: Date | undefined;
}

/** Works out every update job to run. It makes no requests, so the same input always gives the same plan. */
export function buildPlan(input: PlanInput): { plan: Plan; notices: string[] } {
  const entries = new Map<string, PlanEntry>();
  const notices: string[] = [];

  const addJob = (
    ecosystem: EcosystemName,
    index: number | undefined,
    branch: string,
    directories: [string, ...string[]],
    purpose: JobPurpose,
  ): void => {
    const update = index === undefined ? undefined : input.config.updates[index];
    const { packageManager } = ecosystemByName(ecosystem);
    const id = `${ecosystem}-${index ?? "security"}`;
    const commit = input.commits[branch];
    if (commit === undefined) throw new Error(`Branch ${branch} does not exist`);
    let entry = entries.get(id);
    if (entry === undefined) {
      entry = {
        id,
        ecosystem,
        packageManager,
        targetBranch: branch,
        commit,
        settings: {
          separator: update?.["pull-request-branch-name"].separator ?? "/",
          maxLength: update?.["pull-request-branch-name"]["max-length"] ?? 100,
          labels: update?.labels,
          assignees: update?.assignees ?? [],
          milestone: update?.milestone,
          versionLimit: update?.["open-pull-requests-limit"] ?? 0,
        },
        registries: registriesFor(input.config, update),
        jobs: [],
      };
      entries.set(id, entry);
    }
    const existing = input.pullRequests.filter(
      (pr) =>
        pr.base === branch &&
        pr.marker.packageManager === packageManager &&
        overlaps(pr.marker.directories, directories),
    );
    entry.jobs.push({
      id: `${entry.jobs.length}`,
      kind: purpose.kind,
      security:
        purpose.kind === "security" ||
        (purpose.kind === "refresh" && purpose.pullRequest.marker.security),
      directories,
      pullRequest: purpose.kind === "refresh" ? purpose.pullRequest.number : undefined,
      definition: buildJob(
        {
          repository: input.repository,
          private: input.private,
          packageManager,
          directories,
          branch,
          commit,
          update,
          existing,
        },
        purpose,
      ),
    });
  };

  const due = (update: UpdateConfig): boolean =>
    input.scheduledAt === undefined || isDue(update.schedule, input.scheduledAt);
  const branchOf = (update: UpdateConfig): string => update["target-branch"] ?? input.defaultBranch;

  /** The entry whose settings apply. Security updates follow only entries for the default branch, as on GitHub. */
  const findUpdate = (
    names: readonly EcosystemName[],
    branch: string,
    directories: string[],
  ): number =>
    input.config.updates.findIndex(
      (update) =>
        names.includes(update["package-ecosystem"]) &&
        branchOf(update) === branch &&
        overlaps(directories, directoriesOf(update)),
    );

  for (const pr of input.pullRequests) {
    const ecosystem = ecosystems.find((e) => e.packageManager === pr.marker.packageManager);
    const [first, ...rest] = pr.marker.directories;
    if (ecosystem === undefined || first === undefined) continue;
    const index = findUpdate([ecosystem.name], pr.base, pr.marker.directories);
    const update = input.config.updates[index];
    if (update === undefined && !pr.marker.security) {
      notices.push(
        `#${pr.number} is left as it is: no entry in the configuration covers it any more`,
      );
      continue;
    }
    if (update?.["rebase-strategy"] === "disabled") continue;
    const advisories = advisoriesFor(input.vulnerable, pr);
    const refresh = pr.marker.security
      ? pr.outdated || advisories.length === 0
      : // Dependabot leaves newer versions of a group's dependencies to the refresh of its open pull request.
        pr.outdated || (pr.marker.group !== undefined && update !== undefined && due(update));
    if (!refresh) continue;
    addJob(ecosystem.name, index === -1 ? undefined : index, pr.base, [first, ...rest], {
      kind: "refresh",
      pullRequest: pr,
      advisories,
    });
  }

  const securityGroups = new Map<string, { index: number; vulnerable: VulnerableDependency[] }>();
  for (const vulnerable of input.vulnerable) {
    const { directory } = vulnerable;
    const index = findUpdate(vulnerable.ecosystems, input.defaultBranch, [directory]);
    const update = input.config.updates[index];
    const ecosystem = update?.["package-ecosystem"] ?? vulnerable.ecosystems[0];
    if (ecosystem === undefined) continue;
    const grouped = Object.values(update?.groups ?? {}).some(
      (group) => group["applies-to"] === "security-updates",
    );
    if (grouped) {
      const key = JSON.stringify([index, directory]);
      const group = securityGroups.get(key) ?? { index, vulnerable: [] };
      group.vulnerable.push(vulnerable);
      securityGroups.set(key, group);
      continue;
    }
    addJob(ecosystem, update === undefined ? undefined : index, input.defaultBranch, [directory], {
      kind: "security",
      dependencies: [vulnerable.name],
      advisories: vulnerable.advisories,
    });
  }
  for (const { index, vulnerable } of securityGroups.values()) {
    const update = input.config.updates[index];
    const directory = vulnerable[0]?.directory;
    if (update === undefined || directory === undefined) continue;
    addJob(update["package-ecosystem"], index, input.defaultBranch, [directory], {
      kind: "security",
      dependencies: vulnerable.map((dependency) => dependency.name),
      advisories: vulnerable.flatMap((dependency) => dependency.advisories),
    });
  }

  for (const [index, update] of input.config.updates.entries()) {
    if (update["open-pull-requests-limit"] === 0 || !due(update)) continue;
    const [first = "/", ...rest] = directoriesOf(update);
    addJob(update["package-ecosystem"], index, branchOf(update), [first, ...rest], {
      kind: "version",
    });
  }

  return {
    plan: { repository: input.repository, prefix: input.prefix, entries: [...entries.values()] },
    notices,
  };
}

function overlaps(left: readonly string[], right: readonly string[]): boolean {
  return left.some((a) => right.some((b) => sameDirectory(a, b) || sameDirectory(b, a)));
}

function advisoriesFor(vulnerable: VulnerableDependency[], pr: PullRequestState): Advisory[] {
  const names = new Set(pr.marker.dependencies.map((dependency) => dependency.name));
  return vulnerable
    .filter((v) => names.has(v.name) && overlaps([v.directory], pr.marker.directories))
    .flatMap((v) => v.advisories);
}

function registriesFor(
  config: Config,
  update: UpdateConfig | undefined,
): Record<string, unknown>[] {
  if (update === undefined) return [];
  const names = update.registries === "*" ? Object.keys(config.registries) : update.registries;
  return names.map((name) => {
    const registry = config.registries[name];
    if (registry === undefined) throw new Error(`The configuration has no registry named ${name}`);
    return registry;
  });
}

/** The longest value Linux accepts for one environment variable, which is how a step receives the plan. */
const maxEncodedLength = 128 * 1024 - "PLAN=".length - 1;

/** Encodes a plan as one line, to pass between jobs as an output. Unlike an artifact, no other job can replace it. */
export function encodePlan(plan: Plan): string {
  const encoded = gzipSync(JSON.stringify(plan)).toString("base64");
  if (encoded.length > maxEncodedLength) {
    throw new Error(`The plan is ${encoded.length} bytes; a step can receive ${maxEncodedLength}`);
  }
  return encoded;
}

export function decodePlan(encoded: string): Plan {
  return planSchema.parse(JSON.parse(gunzipSync(Buffer.from(encoded, "base64")).toString("utf8")));
}

/** The file that carries one job's events to the publish job. Its name is unique in the plan, so every entry's files can share a directory. */
export function eventsFile(entry: PlanEntry, job: PlannedJob): string {
  return `${entry.id}_${job.id}.jsonl`;
}
