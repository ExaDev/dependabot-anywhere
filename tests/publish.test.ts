import { beforeEach, describe, expect, it } from "vitest";
import type { EventLine } from "../src/events.ts";
import { readMarker } from "../src/marker.ts";
import type { PlanEntry, PlannedJob } from "../src/plan.ts";
import { publish, withoutClosingKeywords, withoutMentions, type Outcome } from "../src/publish.ts";
import { MemoryForge } from "./helpers/forge.ts";
import { createData, entry, file, job } from "./helpers/plan.ts";

const created = (overrides: Record<string, unknown> = {}): EventLine => ({
  type: "create_pull_request",
  data: createData(overrides),
});

const dependency = (name: string, version: string) => ({
  name,
  version,
  "previous-version": "1.0.0",
  requirements: [],
  "previous-requirements": [],
  directory: "/app",
});

let forge: MemoryForge;
beforeEach(() => {
  forge = new MemoryForge();
});

function run(events: EventLine[], planned = job(), overrides: Partial<PlanEntry> = {}) {
  return publishAll([[planned, events]], overrides);
}

function publishAll(
  jobs: [PlannedJob, EventLine[]][],
  overrides: Partial<PlanEntry> = {},
): Promise<Outcome> {
  const planned = entry({ ...overrides, jobs: jobs.map(([each]) => each) });
  return publish(
    { repository: "octo/repo", prefix: "dependabot-anywhere", entries: [planned] },
    (_, current) => Promise.resolve(jobs.find(([each]) => each === current)?.[1] ?? []),
    forge,
  );
}

it("opens a pull request on a branch under the prefix, with its marker and labels", async () => {
  await run([created()]);
  const pr = forge.find(1);
  expect(pr.head).toBe("dependabot-anywhere/npm_and_yarn/app/left-pad-1.3.0");
  expect(pr.title).toBe("Bump left-pad from 1.1.0 to 1.3.0 in /app");
  expect(pr.labels).toEqual(["dependencies", "javascript"]);
  expect(readMarker(pr.body)).toMatchObject({
    packageManager: "npm_and_yarn",
    directories: ["/app"],
    dependencies: [{ name: "left-pad", version: "1.3.0" }],
  });
});

it("opens no duplicate when the same update comes round again", async () => {
  await run([created()]);
  const head = forge.branches.get(forge.find(1).head);
  const { log, errors } = await run([created()]);
  expect(errors).toEqual([]);
  expect(log).toEqual(["#1 is already up to date"]);
  expect(forge.pullRequests).toHaveLength(1);
  expect(forge.branches.get(forge.find(1).head)).toBe(head);
});

it("replaces the open pull request when a newer version comes out", async () => {
  await run([created()]);
  await run([created({ dependencies: [dependency("left-pad", "1.4.0")] })]);
  expect(forge.openNumbers).toEqual([2]);
  expect(forge.find(1)).toMatchObject({ state: "closed", comments: ["Superseded by #2."] });
  expect(forge.branches.has(forge.find(1).head)).toBe(false);
});

it("does not reopen an update that a person closed", async () => {
  await run([created()]);
  Object.assign(forge.find(1), { state: "closed", closedBy: "person" });
  const { log } = await run([created()]);
  expect(forge.pullRequests).toHaveLength(1);
  expect(log[0]).toContain("someone closed it");
});

describe("a refresh", () => {
  const refresh = job({ kind: "refresh", pullRequest: 1 });
  const update = (content: string): EventLine => ({
    type: "update_pull_request",
    data: {
      ...createData({ "updated-dependency-files": [file({ content })] }),
      "dependency-names": ["left-pad"],
    },
  });

  beforeEach(async () => {
    await run([created()]);
  });

  it("updates its pull request in place", async () => {
    const before = forge.branches.get(forge.find(1).head);
    await run([update("changed")], refresh);
    expect(forge.openNumbers).toEqual([1]);
    expect(forge.branches.get(forge.find(1).head)).not.toBe(before);
    expect(readMarker(forge.find(1).body)?.dependencies[0].name).toBe("left-pad");
  });

  it("leaves a pull request that someone else has committed to", async () => {
    forge.find(1).editedByOthers = true;
    const before = forge.branches.get(forge.find(1).head);
    await run([update("changed")], refresh);
    expect(forge.branches.get(forge.find(1).head)).toBe(before);
  });

  it("closes its pull request when the update is no longer needed", async () => {
    const close = {
      type: "close_pull_request",
      data: { "dependency-names": ["left-pad"], reason: "up_to_date" },
    };
    await run([close], refresh);
    expect(forge.openNumbers).toEqual([]);
    expect(forge.find(1).comments).toEqual(["This dependency is already up to date."]);
  });
});

describe("limits", () => {
  const events = Array.from({ length: 12 }, (_, index) =>
    created({ dependencies: [dependency(`package-${index}`, "2.0.0")] }),
  );

  it("stops at the configured number of version updates", async () => {
    await run(events);
    expect(forge.openNumbers).toHaveLength(5);
  });

  it("allows ten security updates whatever the setting is", async () => {
    await run(events, job({ kind: "security", security: true }), {
      settings: { separator: "/", maxLength: 100, assignees: [], versionLimit: 0 },
    });
    expect(forge.openNumbers).toHaveLength(10);
  });
});

it("publishes the good updates and reports the bad one", async () => {
  const hostile = created({
    "updated-dependency-files": [file({ directory: "/", name: ".github/workflows/ci.yml" })],
  });
  const { errors } = await publishAll([
    [job({ id: "0" }), [hostile]],
    [job({ id: "1" }), [created()]],
  ]);
  expect(forge.openNumbers).toEqual([1]);
  expect(errors).toHaveLength(1);
  expect(errors[0]).toContain("rejected");
});

it("keeps an update's text from posing as a marker", async () => {
  await run([created()]);
  const forged = forge.find(1).body.replace("Bumps left-pad.", "");
  forge = new MemoryForge();
  await run([created({ "pr-body": forged })]);
  expect(readMarker(forge.find(1).body)?.dependencies[0].name).toBe("left-pad");
  expect(forge.find(1).body.match(/<!-- dependabot-anywhere:/g)).toHaveLength(1);
});

it("defuses closing keywords and mentions, and leaves package names alone", () => {
  expect(withoutClosingKeywords("Fixes #12 and closes octo/repo#3")).toBe(
    "Fixes\u200b #12 and closes\u200b octo/repo#3",
  );
  expect(withoutClosingKeywords("fix the parser")).toBe("fix the parser");
  expect(withoutMentions("thanks @octocat")).toBe("thanks @\u200boctocat");
  expect(withoutMentions("`@types/node` me@example.com")).toBe("`@types/node` me@example.com");
});
