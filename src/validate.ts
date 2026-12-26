import { basename, posix } from "node:path";
import {
  closeSchema,
  createSchema,
  errorSchema,
  reportLevel,
  updateSchema,
  type EventLine,
  type UpdatedDependency,
  type UpdatedFile,
} from "./events.ts";
import { isInside } from "./paths.ts";
import type { PlanEntry, PlannedJob } from "./plan.ts";

/** A file change that is safe to commit. */
export type FileChange =
  | { path: string; kind: "delete" }
  | { path: string; kind: "submodule"; commit: string }
  | {
      path: string;
      kind: "write";
      mode: "100644" | "100755";
      content: string;
      encoding: "utf-8" | "base64";
    };

export interface Change {
  title: string;
  body: string;
  commitMessage: string;
  files: FileChange[];
}

export type Action =
  | { kind: "create"; change: Change; dependencies: UpdatedDependency[]; group: string | undefined }
  | { kind: "update"; change: Change; pullRequest: number }
  | { kind: "close"; pullRequest: number; reason: CloseReason }
  | { kind: "report"; level: "notice" | "warning" | "error"; message: string };

/** The reasons upstream's updater gives, as the sentence left on the pull request. */
const closeReasons = {
  dependencies_changed:
    "The dependencies to update have changed, so another pull request replaces this one.",
  dependencies_removed: "These dependencies are no longer used here.",
  dependency_removed: "This dependency is no longer used here.",
  dependency_group_empty: "No dependency matches this group any more.",
  up_to_date: "This dependency is already up to date.",
  update_no_longer_possible: "This update is no longer possible.",
} as const;

export type CloseReason = (typeof closeReasons)[keyof typeof closeReasons];

/** Thrown for an event that asks for something its job was not planned to do. */
export class RejectedEventError extends Error {
  override name = "RejectedEventError";
}

function reject(reason: string): never {
  throw new RejectedEventError(reason);
}

/**
 * Turns an event into an action, or throws when it reaches outside what its job may change.
 *
 * The job and entry come from the plan, which was made before any package code ran.
 */
export function validateEvent(event: EventLine, entry: PlanEntry, job: PlannedJob): Action {
  switch (event.type) {
    case "create_pull_request": {
      const data = createSchema.parse(event.data);
      return {
        kind: "create",
        change: validateChange(data, entry, job),
        dependencies: data.dependencies,
        group: data["dependency-group"]?.name,
      };
    }
    case "update_pull_request": {
      const data = updateSchema.parse(event.data);
      return {
        kind: "update",
        change: validateChange(data, entry, job),
        pullRequest: ownPullRequest(job),
      };
    }
    case "close_pull_request": {
      const { reason } = closeSchema.parse(event.data);
      const pullRequest = ownPullRequest(job);
      const known = Object.entries(closeReasons).find(([name]) => name === reason);
      if (known === undefined) reject(`Unknown reason for closing a pull request: ${show(reason)}`);
      return { kind: "close", pullRequest, reason: known[1] };
    }
    case "record_update_job_error":
    case "record_update_job_unknown_error": {
      const data = errorSchema.parse(event.data);
      return {
        kind: "report",
        level: reportLevel(data["error-type"]),
        message: `${show(data["error-type"])} ${show(JSON.stringify(data["error-details"] ?? null))}`,
      };
    }
    default:
      reject(`Unexpected event: ${show(event.type)}`);
  }
}

/** A job may change or close only the pull request it was planned to refresh. */
function ownPullRequest(job: PlannedJob): number {
  if (job.pullRequest === undefined) reject("Only a refresh may change an open pull request");
  return job.pullRequest;
}

function validateChange(
  data: {
    "base-commit-sha": string;
    "updated-dependency-files": UpdatedFile[];
    "pr-title": string;
    "pr-body": string | undefined;
    "commit-message": string;
  },
  entry: PlanEntry,
  job: PlannedJob,
): Change {
  if (data["base-commit-sha"] !== entry.commit) {
    reject(`The update is based on ${show(data["base-commit-sha"])}, not ${entry.commit}`);
  }
  const files = data["updated-dependency-files"].map((file) => validateFile(file, entry, job));
  const paths = new Set(files.map((file) => file.path));
  if (paths.size !== files.length) reject("The update changes one file twice");
  return {
    title: data["pr-title"],
    body: data["pr-body"] ?? "",
    commitMessage: data["commit-message"],
    files,
  };
}

function validateFile(file: UpdatedFile, entry: PlanEntry, job: PlannedJob): FileChange {
  // For a file reached through a symbolic link, Dependabot updates the link's target.
  const path = repositoryPath(
    file.symlink_target ?? posix.join("/", file.directory, file.name),
    file,
  );
  if (!isInside(path, job.directories)) {
    reject(`${show(path)} is outside ${job.directories.join(", ")}`);
  }
  checkGitHubFiles(path, entry, job);

  if (file.deleted === true || file.operation === "delete") return { path, kind: "delete" };
  if (file.content === undefined) reject(`${show(path)} has no content`);

  if (file.type === "submodule" || file.mode === "160000") {
    if (entry.packageManager !== "submodules") {
      reject(`Only gitsubmodule updates may move a submodule: ${show(path)}`);
    }
    if (!/^[0-9a-f]{40}$/.test(file.content)) reject(`${show(path)} has no commit to move to`);
    return { path, kind: "submodule", commit: file.content };
  }

  const mode = file.mode === undefined || file.mode === "" ? "100644" : file.mode;
  if (mode !== "100644" && mode !== "100755") reject(`${show(path)} has mode ${show(mode)}`);
  return {
    path,
    kind: "write",
    mode,
    content: file.content,
    encoding: file.content_encoding === "base64" ? "base64" : "utf-8",
  };
}

/** The path a change is written to, relative to the repository. */
function repositoryPath(raw: string, file: UpdatedFile): string {
  // posix.join folds "..", so the parts are checked as they were given too.
  const given = [file.directory, file.name, file.symlink_target ?? ""].join("/");
  const path = posix.normalize(raw).replace(/^\/+/, "");
  const parts = [...given.split("/"), ...path.split("/")];
  if (parts.includes("..")) reject(`${show(given)} leaves its directory`);
  // eslint-disable-next-line no-control-regex -- control characters are what this looks for
  if (/[\u0000-\u001f\u007f\\]/.test(path))
    reject(`${show(path)} has characters no manifest needs`);
  if (parts.some((part) => part.toLowerCase() === ".git")) reject(`${show(path)} is in .git`);
  if (path === "" || path === "." || path.endsWith("/")) reject(`${show(path)} is not a file`);
  return path;
}

/** Workflows run with the repository's secrets, so only the ecosystem that maintains them may edit them. */
function checkGitHubFiles(path: string, entry: PlanEntry, job: PlannedJob): void {
  const inWorkflows = /^\.github\/workflows\//i.test(path);
  if (entry.packageManager === "github_actions") {
    const isWorkflow = /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path);
    const isAction = /^action\.ya?ml$/.test(basename(path)) && !inWorkflows;
    if (!isWorkflow && !isAction) reject(`${show(path)} is not a workflow or an action`);
    return;
  }
  const configured = job.directories.some((directory) => directory.startsWith("/.github/"));
  if (inWorkflows || (/^\.github\//i.test(path) && !configured)) {
    reject(`Only github-actions updates may change ${show(path)}`);
  }
}

/** Quotes text from an event for a log line, where a line break could start a workflow command. */
function show(text: string): string {
  return JSON.stringify(text.length > 300 ? `${text.slice(0, 300)}…` : text);
}
