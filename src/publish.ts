import { branchName } from "./branch.ts";
import {
  mayReplace,
  resultsOf,
  sameResults,
  type DuplicatePolicy,
  type FileResults,
  type OtherPullRequest,
} from "./duplicates.ts";
import type { EventLine, UpdatedDependency } from "./events.ts";
import type { Forge, ManagedPullRequest } from "./forge.ts";
import { stripMarkers, writeMarker, type Marker } from "./marker.ts";
import { sameDirectory } from "./paths.ts";
import type { Plan, PlanEntry, PlannedJob } from "./plan.ts";
import { RejectedEventError, validateEvent, type Action, type Change } from "./validate.ts";

/** Dependabot's own fixed limit on open security updates. */
const securityLimit = 10;

/** The longest description GitHub accepts. */
const maxBodyLength = 65_536;

/** The label Dependabot adds beside `dependencies`, where it differs from the ecosystem's name. */
const ecosystemLabels: Partial<Record<string, string>> = {
  bundler: "ruby",
  bun: "javascript",
  cargo: "rust",
  composer: "php",
  "dotnet-sdk": "dotnet_sdk",
  "github-actions": "github_actions",
  gitsubmodule: "submodules",
  gomod: "go",
  gradle: "java",
  maven: "java",
  mix: "elixir",
  npm: "javascript",
  nuget: ".NET",
  pip: "python",
  pub: "dart",
  uv: "python:uv",
};

export interface Outcome {
  /** What was done, one line each. */
  log: string[];
  /** What no update can fix. */
  warnings: string[];
  /** What went wrong. Any entry fails the run once everything that can be published has been. */
  errors: string[];
}

/** Publishes what each job's events ask for, as far as the plan allows. */
export async function publish(
  plan: Plan,
  eventsFor: (entry: PlanEntry, job: PlannedJob) => Promise<EventLine[]>,
  forge: Forge,
  duplicates: DuplicatePolicy = "skip",
): Promise<Outcome> {
  const outcome: Outcome = { log: [], warnings: [], errors: [] };
  const publisher = new Publisher(plan, forge, await forge.defaultBranch(), outcome, duplicates);
  await publisher.load();
  for (const entry of plan.entries) {
    for (const job of entry.jobs) {
      const label = `${entry.id} job ${job.id}`;
      try {
        for (const event of await eventsFor(entry, job)) {
          await publisher.apply(entry, job, validateEvent(event, entry, job));
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const verdict = error instanceof RejectedEventError ? "rejected" : "failed";
        outcome.errors.push(`${label} ${verdict}: ${reason}`);
      }
    }
  }
  try {
    await publisher.settleDuplicates();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    outcome.errors.push(`Looking for duplicate pull requests failed: ${reason}`);
  }
  return outcome;
}

class Publisher {
  readonly #plan: Plan;
  readonly #forge: Forge;
  readonly #defaultBranch: string;
  readonly #outcome: Outcome;
  readonly #duplicates: DuplicatePolicy;
  #open: ManagedPullRequest[] = [];
  #others: OtherPullRequest[] | undefined;
  readonly #results = new Map<number, FileResults>();

  constructor(
    plan: Plan,
    forge: Forge,
    defaultBranch: string,
    outcome: Outcome,
    duplicates: DuplicatePolicy,
  ) {
    this.#plan = plan;
    this.#forge = forge;
    this.#defaultBranch = defaultBranch;
    this.#outcome = outcome;
    this.#duplicates = duplicates;
  }

  async load(): Promise<void> {
    this.#open = await this.#forge.managedPullRequests(this.#plan.prefix);
  }

  async apply(entry: PlanEntry, job: PlannedJob, action: Action): Promise<void> {
    switch (action.kind) {
      case "create":
        await this.#create(entry, job, action.change, action.dependencies, action.group);
        return;
      case "update": {
        const pr = this.#managed(action.pullRequest);
        if (pr !== undefined) await this.#update(entry, pr, action.change, pr.marker);
        return;
      }
      case "close": {
        const pr = this.#managed(action.pullRequest);
        if (pr !== undefined) await this.#close(pr, action.reason);
        return;
      }
      case "report": {
        const message = `${entry.id} job ${job.id}: Dependabot reported ${action.message}`;
        const { log, warnings, errors } = this.#outcome;
        ({ notice: log, warning: warnings, error: errors })[action.level].push(message);
        return;
      }
    }
  }

  /** The planned pull request, if it is still open and still ours. */
  #managed(number: number): ManagedPullRequest | undefined {
    const pr = this.#open.find((candidate) => candidate.number === number);
    if (pr === undefined)
      this.#outcome.log.push(`#${number} is no longer open, so it is left alone`);
    return pr;
  }

  async #create(
    entry: PlanEntry,
    job: PlannedJob,
    change: Change,
    dependencies: UpdatedDependency[],
    group: string | undefined,
  ): Promise<void> {
    const [first, ...rest] = dependencies.map((dependency) => ({
      name: dependency.name,
      version: dependency.version,
      directory: dependency.directory,
      removed: dependency.removed,
    }));
    if (first === undefined) return;
    const { prefix } = this.#plan;
    const marker: Marker = {
      prefix,
      packageManager: entry.packageManager,
      directories: job.directories,
      security: job.security,
      group,
      dependencies: [first, ...rest],
    };
    const branch = branchName(
      entry,
      prefix,
      first.directory ?? job.directories[0],
      entry.targetBranch === this.#defaultBranch,
      dependencies,
      group,
    );

    const same = this.#open.find((pr) => pr.headRef === branch);
    if (same !== undefined) {
      await this.#update(entry, same, change, marker);
      return;
    }
    const other = await this.#sameChange(entry.targetBranch, resultsOf(change.files));
    if (other !== undefined && !mayReplace(this.#duplicates, other)) {
      this.#outcome.log.push(`${branch} is not opened: #${other.number} makes the same change`);
      return;
    }
    if (await this.#forge.declined(branch)) {
      this.#outcome.log.push(`${branch} is not proposed again: someone closed it`);
      return;
    }

    const superseded = this.#open.filter((pr) => supersedes(marker, entry, pr));
    if (superseded.length === 0 && this.#limitReached(entry, job)) {
      this.#outcome.log.push(`${branch} is not opened: the limit on open pull requests is reached`);
      return;
    }

    const commit = await this.#forge.commit(
      entry.commit,
      change.files,
      withoutClosingKeywords(change.commitMessage),
    );
    await this.#forge.setBranch(branch, commit.sha);
    const number = await this.#forge.open({
      title: titleOf(change),
      body: bodyOf(change, marker),
      head: branch,
      base: entry.targetBranch,
    });
    this.#open.push({
      number,
      headRef: branch,
      headSha: commit.sha,
      base: entry.targetBranch,
      marker,
    });
    this.#outcome.log.push(`Opened #${number}: ${titleOf(change)}`);

    const { labels, assignees, milestone } = entry.settings;
    const defaults = [
      "dependencies",
      ecosystemLabels[entry.ecosystem] ?? entry.ecosystem.replaceAll("-", "_"),
    ];
    await this.#forge.label(number, labels ?? defaults, labels === undefined);
    await this.#forge.assign(number, assignees, milestone);

    for (const pr of superseded) await this.#close(pr, `Superseded by #${number}.`);
  }

  async #update(
    entry: PlanEntry,
    pr: ManagedPullRequest,
    change: Change,
    marker: Marker,
  ): Promise<void> {
    if (await this.#forge.editedByOthers(pr.number)) {
      this.#outcome.log.push(`#${pr.number} is left alone: someone else has committed to it`);
      return;
    }
    const commit = await this.#forge.commit(
      entry.commit,
      change.files,
      withoutClosingKeywords(change.commitMessage),
    );
    const current = await this.#forge.treeAndParents(pr.headSha);
    if (current.tree === commit.tree && current.parents.includes(entry.commit)) {
      this.#outcome.log.push(`#${pr.number} is already up to date`);
      return;
    }
    await this.#forge.setBranch(pr.headRef, commit.sha);
    await this.#forge.edit(pr.number, { title: titleOf(change), body: bodyOf(change, marker) });
    pr.headSha = commit.sha;
    this.#outcome.log.push(`Updated #${pr.number}: ${titleOf(change)}`);
  }

  /**
   * Leaves one pull request where this workflow and somebody else propose the same change. Theirs may have been opened after ours, so this looks at every pull request of ours and not only at new ones.
   */
  async settleDuplicates(): Promise<void> {
    for (const pr of [...this.#open]) {
      const other = await this.#sameChange(pr.base, await this.#forge.results(pr.number));
      if (other === undefined) continue;
      if (mayReplace(this.#duplicates, other)) {
        await this.#forge.comment(other.number, `Duplicate of #${pr.number}.`);
        await this.#forge.close(other.number);
        this.#others = this.#others?.filter((candidate) => candidate !== other);
        this.#outcome.log.push(`Closed #${other.number}: #${pr.number} makes the same change`);
      } else {
        await this.#close(pr, `Duplicate of #${other.number}.`);
      }
    }
  }

  /** Finds somebody else's open pull request that leaves the same files with the same contents. */
  async #sameChange(base: string, results: FileResults): Promise<OtherPullRequest | undefined> {
    this.#others ??= await this.#forge.otherPullRequests();
    for (const other of this.#others) {
      if (other.base !== base) continue;
      const theirs = this.#results.get(other.number) ?? (await this.#forge.results(other.number));
      this.#results.set(other.number, theirs);
      if (sameResults(theirs, results)) return other;
    }
    return undefined;
  }

  async #close(pr: ManagedPullRequest, reason: string): Promise<void> {
    await this.#forge.comment(pr.number, reason);
    await this.#forge.close(pr.number);
    await this.#forge.deleteBranch(pr.headRef);
    this.#open = this.#open.filter((candidate) => candidate !== pr);
    this.#outcome.log.push(`Closed #${pr.number}: ${reason}`);
  }

  #limitReached(entry: PlanEntry, job: PlannedJob): boolean {
    if (job.security) {
      return this.#open.filter((pr) => pr.marker.security).length >= securityLimit;
    }
    const open = this.#open.filter(
      (pr) =>
        !pr.marker.security &&
        pr.base === entry.targetBranch &&
        pr.marker.packageManager === entry.packageManager &&
        shareDirectory(pr.marker.directories, job.directories),
    );
    return open.length >= entry.settings.versionLimit;
  }
}

/** Whether a new pull request replaces an open one: same place, same group and the same dependencies. */
function supersedes(marker: Marker, entry: PlanEntry, pr: ManagedPullRequest): boolean {
  const names = (m: Marker): string =>
    JSON.stringify(
      [...new Set(m.dependencies.map((d) => `${d.name} ${d.directory ?? ""}`))].sort(),
    );
  return (
    pr.base === entry.targetBranch &&
    pr.marker.packageManager === marker.packageManager &&
    pr.marker.group === marker.group &&
    shareDirectory(pr.marker.directories, marker.directories) &&
    (marker.group !== undefined || names(pr.marker) === names(marker))
  );
}

function shareDirectory(left: readonly string[], right: readonly string[]): boolean {
  return left.some((a) => right.some((b) => sameDirectory(a, b) || sameDirectory(b, a)));
}

function titleOf(change: Change): string {
  return change.title.replaceAll(/\s+/g, " ").slice(0, 256);
}

function bodyOf(change: Change, marker: Marker): string {
  const suffix = `\n\n${writeMarker(marker)}`;
  const body = withoutMentions(withoutClosingKeywords(stripMarkers(change.body))).slice(
    0,
    maxBodyLength - suffix.length,
  );
  return `${body}${suffix}`;
}

const closingKeyword =
  /\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?)(:?\s+)(?=(?:[\w.-]+\/[\w.-]+)?#\d|https?:\/\/)/gi;
const mention = /(?<![\w`/.@-])@(?=[a-z\d])/gi;

/**
 * Stops a commit message or description closing this repository's issues when it is merged. A zero-width space breaks the keyword without changing how it reads, which is how Dependabot treats release notes.
 */
export function withoutClosingKeywords(text: string): string {
  return text.replaceAll(closingKeyword, "$1\u200b$2");
}

/** Stops a description notifying people, in the same way. */
export function withoutMentions(text: string): string {
  return text.replaceAll(mention, "@\u200b");
}
