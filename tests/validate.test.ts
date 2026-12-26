import { describe, expect, it } from "vitest";
import { RejectedEventError, validateEvent } from "../src/validate.ts";
import { commit, createData, entry, file, job } from "./helpers/plan.ts";

const create = (data: Record<string, unknown>) => ({ type: "create_pull_request", data });
const withFile = (overrides: Record<string, unknown>) =>
  create(createData({ "updated-dependency-files": [file(overrides)] }));

it("accepts an update inside the configured directory", () => {
  expect(validateEvent(create(createData()), entry(), job())).toMatchObject({
    kind: "create",
    change: { files: [{ path: "app/package.json", kind: "write", mode: "100644" }] },
  });
});

describe("rejects a file", () => {
  it.each([
    ["that climbs out by name", { name: "../package.json" }],
    ["that climbs out and back in", { name: "../app/package.json" }],
    ["that climbs out by directory", { directory: "/app/../other" }],
    ["in another directory", { directory: "/other" }],
    ["in a directory that shares the prefix", { directory: "/app-other" }],
    ["reached by a link to elsewhere", { symlink_target: "/other/package.json" }],
    ["reached by a link that climbs out", { symlink_target: "/app/../../etc/passwd" }],
    ["in .git", { directory: "/app/.git", name: "config" }],
    ["in .GIT", { directory: "/app/.GIT", name: "config" }],
    ["with a line break in its name", { name: "package.json\nfoo" }],
    ["with a backslash in its name", { name: "..\\package.json" }],
    ["that is a symbolic link", { mode: "120000", content: "/etc/passwd" }],
    ["that is a submodule", { type: "submodule", content: commit }],
    ["with no content", { content: null }],
  ])("%s", (_, overrides) => {
    expect(() => validateEvent(withFile(overrides), entry(), job())).toThrow(RejectedEventError);
  });
});

describe("workflow files", () => {
  const root = job({ directories: ["/"] });
  const actions = entry({ ecosystem: "github-actions", packageManager: "github_actions" });
  const workflow = withFile({ directory: "/", name: ".github/workflows/ci.yml" });

  it("may be changed by github-actions", () => {
    expect(validateEvent(workflow, actions, root)).toMatchObject({
      change: { files: [{ path: ".github/workflows/ci.yml" }] },
    });
  });

  it.each([
    [".github/workflows/ci.yml"],
    [".github/Workflows/ci.yml"],
    [".github/dependabot.yml"],
    [".github/CODEOWNERS"],
  ])("cannot be changed by npm: %s", (name) => {
    expect(() => validateEvent(withFile({ directory: "/", name }), entry(), root)).toThrow(
      RejectedEventError,
    );
  });

  it.each([["package.json"], [".github/workflows/run.sh"], [".github/dependabot.yml"]])(
    "are all github-actions may change: %s",
    (name) => {
      expect(() => validateEvent(withFile({ directory: "/", name }), actions, root)).toThrow(
        RejectedEventError,
      );
    },
  );
});

describe("open pull requests", () => {
  const refresh = job({ kind: "refresh", pullRequest: 7 });
  const update = {
    type: "update_pull_request",
    data: { ...createData(), "dependency-names": ["left-pad"] },
  };
  const close = {
    type: "close_pull_request",
    data: { "dependency-names": ["left-pad"], reason: "up_to_date" },
  };

  it("are updated and closed only by their own refresh", () => {
    expect(validateEvent(update, entry(), refresh)).toMatchObject({
      kind: "update",
      pullRequest: 7,
    });
    expect(validateEvent(close, entry(), refresh)).toMatchObject({ kind: "close", pullRequest: 7 });
    expect(() => validateEvent(update, entry(), job())).toThrow(RejectedEventError);
    expect(() => validateEvent(close, entry(), job())).toThrow(RejectedEventError);
  });

  it("are not closed with text of the updater's choosing", () => {
    const event = { ...close, data: { ...close.data, reason: "see https://example.com" } };
    expect(() => validateEvent(event, entry(), refresh)).toThrow(RejectedEventError);
  });
});

it("rejects an update based on another commit", () => {
  const event = create(createData({ "base-commit-sha": "2".repeat(40) }));
  expect(() => validateEvent(event, entry(), job())).toThrow(RejectedEventError);
});

it("rejects two changes to one file", () => {
  const event = create(createData({ "updated-dependency-files": [file(), file()] }));
  expect(() => validateEvent(event, entry(), job())).toThrow(RejectedEventError);
});

it("rejects an event it does not know", () => {
  expect(() => validateEvent({ type: "merge_pull_request", data: {} }, entry(), job())).toThrow(
    RejectedEventError,
  );
});

it("accepts a submodule only from gitsubmodule", () => {
  const event = withFile({
    directory: "/",
    name: "vendor/lib",
    type: "submodule",
    content: commit,
  });
  const submodules = entry({ ecosystem: "gitsubmodule", packageManager: "submodules" });
  expect(validateEvent(event, submodules, job({ directories: ["/"] }))).toMatchObject({
    change: { files: [{ path: "vendor/lib", kind: "submodule", commit }] },
  });
});

it("accepts directories given as a glob", () => {
  const event = withFile({ directory: "/packages/a" });
  const packages = job({ directories: ["/packages/*"] });
  expect(validateEvent(event, entry(), packages)).toMatchObject({ kind: "create" });
  expect(() => validateEvent(withFile({ directory: "/other" }), entry(), packages)).toThrow(
    RejectedEventError,
  );
});
