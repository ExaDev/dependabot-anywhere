/** The first job: works out which updates to run. It holds no write access and runs no package code. */
import { z } from "zod";
import { annotate, env, setOutput } from "../actions.ts";
import { alertSchema, vulnerableDependencies, type Alert } from "../alerts.ts";
import { loadConfig, type Config } from "../config.ts";
import { pullRequestSchema, selectManaged, type ManagedPullRequest } from "../forge.ts";
import { GitHub, GitHubError } from "../github.ts";
import { buildPlan, encodePlan, type PullRequestState } from "../plan.ts";

const github = new GitHub(env("GITHUB_REPOSITORY"), env("GITHUB_TOKEN"));
const prefix = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9-]{0,49}$/,
    "branch-prefix must be lower-case letters, digits and hyphens",
  )
  .parse(env("BRANCH_PREFIX"));

const fileSchema = z.object({ content: z.string(), encoding: z.literal("base64") });
const comparisonSchema = z.object({
  merge_base_commit: z.object({ sha: z.string() }),
  files: z.array(z.object({ filename: z.string() })).default([]),
});
/** GitHub lists at most this many files in a comparison. */
const comparisonLimit = 300;

const repository = await github.request(
  z.object({ default_branch: z.string(), private: z.boolean() }),
  "GET",
  "",
);

async function readFile(path: string): Promise<string | undefined> {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  const ref = encodeURIComponent(repository.default_branch);
  try {
    const file = await github.request(fileSchema, "GET", `/contents/${encoded}?ref=${ref}`);
    return Buffer.from(file.content, "base64").toString("utf8");
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) return undefined;
    throw error;
  }
}

async function readConfig(): Promise<Config> {
  // An input that the caller leaves out arrives as an empty string.
  const named = process.env.CONFIG_FILE === "" ? undefined : process.env.CONFIG_FILE;
  const loaded = await loadConfig(readFile, named);
  if (loaded === undefined) {
    annotate("notice", "There is no .github/dependabot.yml, so only security updates run");
    return { version: 2, registries: {}, updates: [] };
  }
  for (const warning of loaded.warnings) annotate("warning", warning);
  return loaded.config;
}

async function readAlerts(): Promise<Alert[]> {
  if (env("SECURITY_UPDATES") !== "true") return [];
  try {
    return await github.list(alertSchema, "/dependabot/alerts?state=open&per_page=100");
  } catch (error) {
    if (error instanceof GitHubError && /alerts are disabled/i.test(error.message)) {
      annotate("notice", "Dependabot alerts are disabled here, so there are no security updates");
      return [];
    }
    throw error;
  }
}

/** Whether the base branch has changed a file that the pull request changes too. */
async function isOutdated(pr: ManagedPullRequest, base: string): Promise<boolean> {
  const own = await github.request(comparisonSchema, "GET", `/compare/${base}...${pr.headSha}`);
  const since = await github.request(
    comparisonSchema,
    "GET",
    `/compare/${own.merge_base_commit.sha}...${base}`,
  );
  if (own.files.length >= comparisonLimit || since.files.length >= comparisonLimit) return true;
  const changed = new Set(since.files.map((file) => file.filename));
  return own.files.some((file) => changed.has(file.filename));
}

const config = await readConfig();
const vulnerable = vulnerableDependencies(await readAlerts());
const managed = selectManaged(
  await github.list(pullRequestSchema, "/pulls?state=open&per_page=100"),
  github.repository,
  prefix,
  // This job has no credential that names the App. The publish job does, and checks for it exactly before it writes.
  (login) => login.endsWith("[bot]"),
);

const branches = new Set([
  repository.default_branch,
  ...config.updates.flatMap((update) => update["target-branch"] ?? []),
  ...managed.map((pr) => pr.base),
]);
const commits: Record<string, string> = {};
for (const branch of branches) {
  const { commit } = await github.request(
    z.object({ commit: z.object({ sha: z.string() }) }),
    "GET",
    `/branches/${encodeURIComponent(branch)}`,
  );
  commits[branch] = commit.sha;
}

const pullRequests: PullRequestState[] = [];
for (const pr of managed) {
  pullRequests.push({ ...pr, outdated: await isOutdated(pr, commits[pr.base] ?? pr.base) });
}

const { plan, notices } = buildPlan({
  repository: github.repository,
  private: repository.private,
  defaultBranch: repository.default_branch,
  prefix,
  config,
  commits,
  vulnerable,
  pullRequests,
  scheduledAt: env("FOLLOW_SCHEDULE") === "true" ? new Date() : undefined,
});

for (const notice of notices) annotate("notice", notice);
for (const entry of plan.entries) {
  const kinds = Map.groupBy(entry.jobs, (job) => job.kind);
  const counts = [...kinds].map(([kind, jobs]) => `${jobs.length} ${kind}`).join(", ");
  console.log(`${entry.id} on ${entry.targetBranch}: ${counts}`);
}
if (plan.entries.length === 0) console.log("Nothing to update");
setOutput("plan", encodePlan(plan));
setOutput("entries", JSON.stringify(plan.entries.map((entry) => entry.id)));
// Somebody else can propose the same change on a day with nothing to update, so open pull requests still need looking at.
setOutput("review", String(managed.length > 0));
