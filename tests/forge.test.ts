import { expect, it } from "vitest";
import { branchName } from "../src/branch.ts";
import { selectManaged, type PullRequest } from "../src/forge.ts";
import { writeMarker } from "../src/marker.ts";
import { entry } from "./helpers/plan.ts";

const body = writeMarker({
  prefix: "dependabot-anywhere",
  packageManager: "npm_and_yarn",
  directories: ["/"],
  security: false,
  dependencies: [{ name: "left-pad", version: "1.3.0" }],
});

const pullRequest = (overrides: Partial<PullRequest> = {}): PullRequest => ({
  number: 1,
  body,
  user: { login: "app[bot]" },
  merged_at: null,
  head: { ref: "dependabot-anywhere/x", sha: "a", repo: { full_name: "octo/repo" } },
  base: { ref: "main" },
  ...overrides,
});

const select = (pr: PullRequest) =>
  selectManaged([pr], "octo/repo", "dependabot-anywhere", (login) => login === "app[bot]");

it("recognises the App's own pull request", () => {
  expect(select(pullRequest())).toHaveLength(1);
});

it.each<[string, Partial<PullRequest>]>([
  [
    "a fork",
    { head: { ref: "dependabot-anywhere/x", sha: "a", repo: { full_name: "evil/repo" } } },
  ],
  ["another author", { user: { login: "mallory" } }],
  [
    "a branch outside the prefix",
    { head: { ref: "main", sha: "a", repo: { full_name: "octo/repo" } } },
  ],
  ["no marker", { body: "Bump left-pad" }],
  ["two markers", { body: body + body }],
])("does not adopt a pull request from %s", (_, overrides) => {
  expect(select(pullRequest(overrides))).toEqual([]);
});

const name = (dependency: Record<string, unknown>, overrides = {}, directory = "/") =>
  branchName(
    entry(overrides),
    "dependabot-anywhere",
    directory,
    true,
    [
      {
        name: "left-pad",
        version: "1.3.0",
        "previous-version": undefined,
        requirements: undefined,
        "previous-requirements": undefined,
        directory: undefined,
        removed: undefined,
        ...dependency,
      },
    ],
    undefined,
  );

it.each<[Record<string, unknown>, string]>([
  [{ name: "@types/node" }, "types/node-1.3.0"],
  [{ name: "org.example:lib" }, "org.example-lib-1.3.0"],
  [{ version: "b".repeat(40) }, "left-pad-bbbbbbb"],
  [{ removed: true }, "left-pad-removed"],
  [{ version: "../../main" }, "left-pad-/main"],
  [{ version: "1..2 ~^:?*[\\" }, "left-pad-1.2-"],
])("names the branch for %j", (dependency, expected) => {
  expect(name(dependency)).toBe(`dependabot-anywhere/npm_and_yarn/${expected}`);
});

it("always stays under the prefix and inside the length limit", () => {
  const long = name({ name: "x".repeat(300) });
  expect(long.startsWith("dependabot-anywhere/")).toBe(true);
  expect(long).toHaveLength(100);
  const settings = { separator: "-", maxLength: 100, assignees: [], versionLimit: 5 };
  expect(name({}, { settings }, "/app")).toBe(
    "dependabot-anywhere-npm_and_yarn-app-left-pad-1.3.0",
  );
});
