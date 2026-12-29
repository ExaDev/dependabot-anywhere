import { expect, it } from "vitest";
import { loadConfig, parseConfig, type Schedule } from "../src/config.ts";
import { registryCredentials } from "../src/credentials.ts";
import { buildJob } from "../src/job.ts";
import { isDue } from "../src/schedule.ts";

const parse = (entry: string) => {
  const { config, warnings } = parseConfig(
    `version: 2\nupdates:\n  - package-ecosystem: pip\n    directory: /\n    schedule: {interval: daily}\n${entry}`,
  );
  const [update] = config.updates;
  if (update === undefined) throw new Error("no entry");
  return { update, warnings };
};

const jobFor = (entry: string) =>
  buildJob(
    {
      repository: "octo/repo",
      private: true,
      packageManager: "pip",
      directories: ["/"],
      branch: "main",
      commit: "a".repeat(40),
      update: parse(entry).update,
      existing: [],
    },
    { kind: "version" },
  );

it("maps dependabot.yml options onto the job", () => {
  const job = jobFor(`
    versioning-strategy: increase
    commit-message: {prefix: deps, include: scope}
    cooldown: {default-days: 7}
    allow:
      - dependency-name: "django*"
      - dependency-type: production
    ignore:
      - dependency-name: flask
      - dependency-name: requests
        versions: ["3.x"]
        update-types: ["version-update:semver-major"]
    groups:
      all: {}
`);
  expect(job).toMatchObject({
    "requirements-update-strategy": "bump_versions",
    "commit-message-options": { prefix: "deps", "include-scope": true },
    cooldown: { "default-days": 7 },
    "allowed-updates": [
      { "dependency-name": "django*", "dependency-type": "all", "update-type": "all" },
      { "dependency-type": "production", "update-type": "all" },
    ],
    "ignore-conditions": [
      { "dependency-name": "flask", "version-requirement": ">= 0" },
      { "dependency-name": "requests", "update-types": ["version-update:semver-major"] },
      { "dependency-name": "requests", "version-requirement": "3.x" },
    ],
    "dependency-groups": [{ name: "all", rules: { patterns: ["*"] } }],
    "repo-private": true,
  });
});

it("refuses manifest code once a registry is configured, unless told otherwise", () => {
  expect(jobFor("")["reject-external-code"]).toBe(false);
  expect(jobFor("    registries: [private]\n")["reject-external-code"]).toBe(true);
  expect(
    jobFor("    registries: [private]\n    insecure-external-code-execution: allow\n")[
      "reject-external-code"
    ],
  ).toBe(false);
});

it("warns about options it does not act on, and refuses multi-ecosystem groups", () => {
  expect(parse("    reviewers: [octocat]\n").warnings).toEqual([
    "updates[0].reviewers in .github/dependabot.yml has no effect here",
  ]);
  expect(() => parseConfig("version: 2\nmulti-ecosystem-groups: {infra: {}}\nupdates: []")).toThrow(
    "multi-ecosystem-groups is not supported",
  );
});

const schedule = (overrides: Partial<Schedule>): Schedule => ({
  interval: "daily",
  day: "monday",
  timezone: "Etc/UTC",
  ...overrides,
});

it.each<[string, Partial<Schedule>, string, boolean]>([
  ["daily on a Friday", {}, "2024-01-05T12:00:00Z", true],
  ["daily on a Saturday", {}, "2024-01-06T12:00:00Z", false],
  ["weekly on its day", { interval: "weekly", day: "sunday" }, "2024-01-07T12:00:00Z", true],
  ["weekly on another", { interval: "weekly", day: "sunday" }, "2024-01-08T12:00:00Z", false],
  ["monthly", { interval: "monthly" }, "2024-02-01T12:00:00Z", true],
  ["quarterly in April", { interval: "quarterly" }, "2024-04-01T12:00:00Z", true],
  ["quarterly in May", { interval: "quarterly" }, "2024-05-01T12:00:00Z", false],
  ["semiannually in July", { interval: "semiannually" }, "2024-07-01T12:00:00Z", true],
  ["semiannually in April", { interval: "semiannually" }, "2024-04-01T12:00:00Z", false],
  ["yearly", { interval: "yearly" }, "2024-01-01T12:00:00Z", true],
  ["cron today", { interval: "cron", cronjob: "0 9 * * 3" }, "2024-01-03T23:00:00Z", true],
  ["cron another day", { interval: "cron", cronjob: "0 9 * * 3" }, "2024-01-04T01:00:00Z", false],
  ["cron at midnight", { interval: "cron", cronjob: "0 0 * * 3" }, "2024-01-03T12:00:00Z", true],
  [
    "the entry's own time zone",
    { interval: "weekly", timezone: "Pacific/Auckland" },
    "2024-01-07T12:00:00Z",
    true,
  ],
])("knows whether an entry is due: %s", (_, overrides, now, expected) => {
  expect(isDue(schedule(overrides), new Date(now))).toBe(expected);
});

it("keeps registry secrets out of the job file", () => {
  const { credentials, environment } = registryCredentials(
    [
      { type: "npm-registry", url: "https://npm.example.com", token: "${{ secrets.NPM }}" },
      { type: "git", url: "https://github.com", username: "x", password: "${{secrets.GIT}}" },
    ],
    { NPM: "to$ken", GIT: "hunter2" },
  );
  expect(JSON.stringify(credentials)).not.toMatch(/to\$ken|hunter2/);
  expect(credentials[0]).toMatchObject({
    type: "npm_registry",
    token: "$DEPENDABOT_REGISTRY_0_TOKEN",
  });
  expect(credentials[1]).toMatchObject({ type: "git_source", host: "github.com" });
  expect(environment.DEPENDABOT_REGISTRY_0_TOKEN).toBe("to$ken");
  expect(() =>
    registryCredentials([{ type: "npm-registry", token: "${{secrets.X}}" }], {}),
  ).toThrow("X was not passed in");
});

const reading = (files: Record<string, string>) => (path: string) => Promise.resolve(files[path]);
const configured = (ecosystem: string) =>
  `version: 2\nupdates: [{package-ecosystem: ${ecosystem}, directory: /, schedule: {interval: daily}}]`;

it("reads the configuration a caller names, and not dependabot.yml", async () => {
  const read = reading({
    ".github/dependabot.yml": configured("npm"),
    ".github/other.yml": configured("pip"),
  });
  const ecosystem = async (file?: string) =>
    (await loadConfig(read, file))?.config.updates[0]?.["package-ecosystem"];
  expect(await ecosystem()).toBe("npm");
  expect(await ecosystem(".github/other.yml")).toBe("pip");
});

it("finds dependabot.yaml, and needs no configuration at all", async () => {
  const yaml = reading({ ".github/dependabot.yaml": configured("npm") });
  expect(await loadConfig(yaml, undefined)).toBeDefined();
  expect(await loadConfig(reading({}), undefined)).toBeUndefined();
});

it("refuses a named configuration that is missing", async () => {
  const read = reading({ ".github/dependabot.yml": configured("npm") });
  await expect(loadConfig(read, ".github/typo.yml")).rejects.toThrow(".github/typo.yml");
});
