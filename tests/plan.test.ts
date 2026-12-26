import { describe, expect, it } from "vitest";
import { vulnerableDependencies, type Alert } from "../src/alerts.ts";
import { parseConfig } from "../src/config.ts";
import type { Marker } from "../src/marker.ts";
import { buildPlan, decodePlan, encodePlan, eventsFile, type PlanInput } from "../src/plan.ts";

const alert = (overrides: {
  ecosystem?: string;
  name?: string;
  manifest?: string;
  patched?: string | null;
}): Alert => ({
  dependency: {
    package: { ecosystem: overrides.ecosystem ?? "npm", name: overrides.name ?? "lodash" },
    manifest_path: overrides.manifest ?? "app/package-lock.json",
  },
  security_vulnerability: {
    vulnerable_version_range: "< 4.17.21",
    first_patched_version:
      overrides.patched === null ? null : { identifier: overrides.patched ?? "4.17.21" },
  },
});

const npm = (extra = "") => `
version: 2
updates:
  - package-ecosystem: npm
    directory: /app
    schedule:
      interval: weekly
${extra}`;

function plan(yaml: string, input: Partial<PlanInput> = {}) {
  return buildPlan({
    repository: "octo/repo",
    private: false,
    defaultBranch: "main",
    prefix: "dependabot-anywhere",
    config: parseConfig(yaml).config,
    commits: { main: "a".repeat(40), next: "b".repeat(40) },
    vulnerable: [],
    pullRequests: [],
    scheduledAt: undefined,
    ...input,
  });
}

const jobsOf = (result: ReturnType<typeof plan>) =>
  result.plan.entries.flatMap((entry) => entry.jobs);

function pullRequest(marker: Partial<Marker> = {}, outdated = false) {
  return {
    number: 4,
    headRef: "dependabot-anywhere/npm_and_yarn/app/lodash-4.17.21",
    headSha: "c".repeat(40),
    base: "main",
    outdated,
    marker: {
      prefix: "dependabot-anywhere",
      packageManager: "npm_and_yarn",
      directories: ["/app"],
      security: false,
      dependencies: [{ name: "lodash", version: "4.17.21", directory: "/app" }],
      ...marker,
    } satisfies Marker,
  };
}

describe("version updates", () => {
  it("come from dependabot.yml, pinned to the branch's commit", () => {
    const [entry] = plan(npm("    target-branch: next\n")).plan.entries;
    expect(entry).toMatchObject({ ecosystem: "npm", targetBranch: "next", commit: "b".repeat(40) });
    expect(entry?.jobs[0]?.definition).toMatchObject({
      "package-manager": "npm_and_yarn",
      "security-updates-only": false,
      source: { directories: ["/app"], branch: "next", commit: "b".repeat(40) },
    });
  });

  it("run only on their day when the schedule is followed", () => {
    const monday = new Date("2024-01-01T06:00:00Z");
    const tuesday = new Date("2024-01-02T06:00:00Z");
    expect(jobsOf(plan(npm(), { scheduledAt: monday }))).toHaveLength(1);
    expect(jobsOf(plan(npm(), { scheduledAt: tuesday }))).toHaveLength(0);
  });

  it("stop at a limit of zero, which leaves security updates on", () => {
    const vulnerable = vulnerableDependencies([alert({})]);
    const jobs = jobsOf(plan(npm("    open-pull-requests-limit: 0\n"), { vulnerable }));
    expect(jobs.map((job) => job.kind)).toEqual(["security"]);
  });

  it("tell Dependabot what is already proposed", () => {
    const [job] = jobsOf(plan(npm(), { pullRequests: [pullRequest()] }));
    expect(job?.definition["existing-pull-requests"]).toEqual([
      {
        "pr-number": 4,
        dependencies: [
          { "dependency-name": "lodash", "dependency-version": "4.17.21", directory: "/app" },
        ],
      },
    ]);
  });
});

describe("security updates", () => {
  it("gather a dependency's alerts into one job", () => {
    const vulnerable = vulnerableDependencies([alert({}), alert({ patched: "4.17.20" })]);
    const [job] = jobsOf(plan(npm(), { vulnerable, scheduledAt: new Date("2024-01-02") }));
    expect(job).toMatchObject({ kind: "security", security: true, directories: ["/app"] });
    expect(job?.definition).toMatchObject({
      command: "security",
      dependencies: ["lodash"],
      "security-updates-only": true,
      "security-advisories": [
        { "affected-versions": ["< 4.17.21"], "patched-versions": ["4.17.21"] },
        { "affected-versions": ["< 4.17.21"], "patched-versions": ["4.17.20"] },
      ],
    });
  });

  it("do not need dependabot.yml to cover the dependency", () => {
    const vulnerable = vulnerableDependencies([
      alert({ ecosystem: "pip", name: "jinja2", manifest: "requirements.txt" }),
    ]);
    const security = plan(npm(), { vulnerable }).plan.entries.find((e) => e.id === "pip-security");
    expect(security?.jobs[0]).toMatchObject({ kind: "security", directories: ["/"] });
  });

  it("leave out alerts that have no fix", () => {
    expect(vulnerableDependencies([alert({ patched: null })])).toEqual([]);
  });

  it("ignore an entry for another branch", () => {
    const vulnerable = vulnerableDependencies([alert({})]);
    const { entries } = plan(npm("    target-branch: next\n"), { vulnerable }).plan;
    expect(entries.map((e) => [e.id, e.targetBranch])).toEqual([
      ["npm-security", "main"],
      ["npm-0", "next"],
    ]);
  });

  it("share a job when a security group covers them", () => {
    const grouped = npm("    groups:\n      fixes:\n        applies-to: security-updates\n");
    const vulnerable = vulnerableDependencies([alert({}), alert({ name: "minimist" })]);
    const security = jobsOf(plan(grouped, { vulnerable })).filter((job) => job.security);
    expect(security).toHaveLength(1);
    expect(security[0]?.definition.dependencies).toEqual(["lodash", "minimist"]);
  });

  it.each([
    ["npm", "bun.lock", "bun"],
    ["npm", "yarn.lock", "npm"],
    ["pip", "uv.lock", "uv"],
    ["pip", "requirements.txt", "pip"],
    ["maven", "build.gradle.kts", "gradle"],
    ["maven", "pom.xml", "maven"],
    ["maven", "build.sbt", "sbt"],
    ["actions", ".github/workflows/ci.yml", "github-actions"],
  ])("pick the tool for a %s alert on %s", (ecosystem, manifest, expected) => {
    const [found] = vulnerableDependencies([alert({ ecosystem, manifest })]);
    expect(found).toMatchObject({ directory: "/" });
    expect(found?.ecosystems[0]).toBe(expected);
  });
});

describe("refreshes", () => {
  it("run for a pull request whose files changed on its base", () => {
    const [refresh] = jobsOf(plan(npm(), { pullRequests: [pullRequest({}, true)] }));
    expect(refresh).toMatchObject({ kind: "refresh", pullRequest: 4 });
    expect(refresh?.definition).toMatchObject({
      "updating-a-pull-request": true,
      dependencies: ["lodash"],
    });
  });

  it("do not run for one that is current", () => {
    const jobs = jobsOf(plan(npm(), { pullRequests: [pullRequest()] }));
    expect(jobs.map((job) => job.kind)).toEqual(["version"]);
  });

  it("run for every open group, since only a refresh adds newer versions to it", () => {
    const grouped = npm('    groups:\n      all:\n        patterns: ["*"]\n');
    const [refresh] = jobsOf(plan(grouped, { pullRequests: [pullRequest({ group: "all" })] }));
    expect(refresh?.definition).toMatchObject({ "dependency-group-to-refresh": "all" });
  });

  it("run for a security update whose alerts are gone, so that it is closed", () => {
    const [refresh] = jobsOf(plan(npm(), { pullRequests: [pullRequest({ security: true })] }));
    expect(refresh).toMatchObject({ kind: "refresh", security: true });
  });

  it("are turned off by rebase-strategy", () => {
    const disabled = npm("    rebase-strategy: disabled\n");
    const jobs = jobsOf(plan(disabled, { pullRequests: [pullRequest({}, true)] }));
    expect(jobs.map((job) => job.kind)).toEqual(["version"]);
  });
});

it("survives the trip between jobs", () => {
  const { plan: original } = plan(npm());
  expect(decodePlan(encodePlan(original))).toEqual(JSON.parse(JSON.stringify(original)));
});

it("gives every job in a plan its own events file", () => {
  const vulnerable = vulnerableDependencies([
    alert({}),
    alert({ name: "minimist" }),
    alert({ name: "qs", manifest: "other/package-lock.json" }),
    alert({ ecosystem: "pip", name: "jinja2", manifest: "requirements.txt" }),
  ]);
  const { entries } = plan(npm(), { vulnerable }).plan;
  const files = entries.flatMap((entry) => entry.jobs.map((job) => eventsFile(entry, job)));
  expect(files.length).toBeGreaterThan(entries.length);
  expect(new Set(files).size).toBe(files.length);
});
