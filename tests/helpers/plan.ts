import type { PlanEntry, PlannedJob } from "../../src/plan.ts";

export const commit = "1".repeat(40);

export function job(overrides: Partial<PlannedJob> = {}): PlannedJob {
  return {
    id: "0",
    kind: "version",
    security: false,
    directories: ["/app"],
    definition: {},
    ...overrides,
  };
}

export function entry(overrides: Partial<PlanEntry> = {}): PlanEntry {
  return {
    id: "npm-0",
    ecosystem: "npm",
    packageManager: "npm_and_yarn",
    targetBranch: "main",
    commit,
    settings: { separator: "/", maxLength: 100, assignees: [], versionLimit: 5 },
    registries: [],
    jobs: [job()],
    ...overrides,
  };
}

export function file(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "package.json",
    directory: "/app",
    content: "{}\n",
    content_encoding: "utf-8",
    deleted: false,
    operation: "update",
    support_file: false,
    type: "file",
    mode: "100644",
    ...overrides,
  };
}

export function createData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    "base-commit-sha": commit,
    dependencies: [
      {
        name: "left-pad",
        version: "1.3.0",
        "previous-version": "1.1.0",
        requirements: [{ file: "package.json", groups: [], requirement: "1.3.0", source: null }],
        "previous-requirements": [
          { file: "package.json", groups: [], requirement: "1.1.0", source: null },
        ],
        directory: "/app",
      },
    ],
    "updated-dependency-files": [file()],
    "pr-title": "Bump left-pad from 1.1.0 to 1.3.0 in /app",
    "pr-body": "Bumps left-pad.",
    "commit-message": "Bump left-pad from 1.1.0 to 1.3.0 in /app",
    "dependency-group": null,
    ...overrides,
  };
}
