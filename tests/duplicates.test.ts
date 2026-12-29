import { beforeEach, describe, expect, it } from "vitest";
import { resultsOf, sameResults, type DuplicatePolicy } from "../src/duplicates.ts";
import { selectOthers, type PullRequest } from "../src/forge.ts";
import { publish } from "../src/publish.ts";
import type { FileChange } from "../src/validate.ts";
import { MemoryForge } from "./helpers/forge.ts";
import { createData, entry } from "./helpers/plan.ts";

const write = (
  path: string,
  content: string,
  encoding: "utf-8" | "base64" = "utf-8",
): FileChange => ({
  path,
  kind: "write",
  mode: "100644",
  content,
  encoding,
});

it("names contents the way Git does", () => {
  const results = resultsOf([
    write("a", "hello\n"),
    write("b", "aGVsbG8K", "base64"),
    { path: "c", kind: "delete" },
  ]);
  const hello = "ce013625030ba8dba906f756967f9e9ca394464a";
  expect([...results]).toEqual([
    ["a", hello],
    ["b", hello],
    ["c", "deleted"],
  ]);
});

it("counts only exactly the same files and contents as the same change", () => {
  const change = resultsOf([write("a", "1"), write("b", "2")]);
  expect(sameResults(change, resultsOf([write("b", "2"), write("a", "1")]))).toBe(true);
  expect(sameResults(change, resultsOf([write("a", "1")]))).toBe(false);
  expect(sameResults(change, resultsOf([write("a", "1"), write("b", "3")]))).toBe(false);
  expect(sameResults(change, resultsOf([write("a", "1"), write("c", "2")]))).toBe(false);
  expect(sameResults(resultsOf([]), resultsOf([]))).toBe(false);
});

describe("somebody else's pull request with the same change", () => {
  let forge: MemoryForge;
  beforeEach(() => {
    forge = new MemoryForge();
  });

  const other = (author: string, content = "{}\n", base = "main") => ({
    number: 900,
    base,
    author,
    files: [write("app/package.json", content)],
    comments: [],
  });
  const run = (policy?: DuplicatePolicy) =>
    publish(
      { repository: "octo/repo", prefix: "dependabot-anywhere", entries: [entry()] },
      () => Promise.resolve([{ type: "create_pull_request", data: createData() }]),
      forge,
      policy,
    );

  it("is left alone, and nothing is opened beside it", async () => {
    forge.others = [other("dependabot[bot]")];
    const { log, errors } = await run();
    expect(errors).toEqual([]);
    expect(forge.pullRequests).toEqual([]);
    expect(forge.others).toHaveLength(1);
    expect(log[0]).toContain("#900 makes the same change");
  });

  it("wins when it was opened after ours, until it is closed", async () => {
    await run();
    expect(forge.openNumbers).toEqual([1]);
    forge.others = [other("renovate[bot]")];
    await run();
    expect(forge.find(1)).toMatchObject({ state: "closed", comments: ["Duplicate of #900."] });
    forge.others = [];
    await run();
    expect(forge.openNumbers).toEqual([2]);
  });

  it("is noticed on a day with nothing to update", async () => {
    await run();
    forge.others = [other("dependabot[bot]")];
    await publish(
      { repository: "octo/repo", prefix: "dependabot-anywhere", entries: [] },
      () => Promise.reject(new Error("there are no jobs")),
      forge,
    );
    expect(forge.openNumbers).toEqual([]);
  });

  it("gives way to ours under replace when GitHub's Dependabot opened it", async () => {
    const native = other("dependabot[bot]");
    forge.others = [native];
    await run("replace");
    expect(forge.openNumbers).toEqual([1]);
    expect(forge.others).toEqual([]);
    expect(native.comments).toEqual(["Duplicate of #1."]);
  });

  it("is never closed under replace when anybody else opened it", async () => {
    forge.others = [other("octocat")];
    await run("replace");
    expect(forge.pullRequests).toEqual([]);
    expect(forge.others).toHaveLength(1);
  });

  it.each([
    ["different contents", other("dependabot[bot]", '{"a":1}\n')],
    ["another base branch", other("dependabot[bot]", "{}\n", "next")],
  ])("does not count with %s", async (_, pullRequest) => {
    forge.others = [pullRequest];
    await run("replace");
    expect(forge.openNumbers).toEqual([1]);
    expect(forge.others).toHaveLength(1);
  });
});

it("ignores forks, so nobody outside can hold an update back", () => {
  const pullRequest = (login: string, repository: string): PullRequest => ({
    number: 1,
    body: null,
    user: { login },
    merged_at: null,
    head: { ref: "x", sha: "a", repo: { full_name: repository } },
    base: { ref: "main" },
  });
  const select = (pr: PullRequest) => selectOthers([pr], "octo/repo", "app[bot]");
  expect(select(pullRequest("dependabot[bot]", "octo/repo"))).toHaveLength(1);
  expect(select(pullRequest("mallory", "mallory/repo"))).toEqual([]);
  expect(select(pullRequest("app[bot]", "octo/repo"))).toEqual([]);
});
