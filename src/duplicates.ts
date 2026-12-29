import { createHash } from "node:crypto";
import type { FileChange } from "./validate.ts";

/** What a pull request does to each file: the Git blob it leaves there, or `deleted`. */
export type FileResults = ReadonlyMap<string, string>;

/** An open pull request that this workflow did not raise. */
export interface OtherPullRequest {
  number: number;
  base: string;
  author: string;
}

/**
 * What to do when somebody else's open pull request makes exactly the same change.
 *
 * `skip` leaves theirs and gives way. `replace` closes theirs, but only when GitHub's own Dependabot raised it; it gives way to anyone else.
 */
export type DuplicatePolicy = "skip" | "replace";

const nativeDependabot = "dependabot[bot]";

/** Whether the policy lets this workflow's pull request stand in place of another. */
export function mayReplace(policy: DuplicatePolicy, other: OtherPullRequest): boolean {
  return policy === "replace" && other.author === nativeDependabot;
}

/** The results that proposed changes would have, as Git would record them. */
export function resultsOf(files: readonly FileChange[]): FileResults {
  return new Map(
    files.map((file) => {
      switch (file.kind) {
        case "delete":
          return [file.path, "deleted"];
        case "submodule":
          return [file.path, file.commit];
        case "write": {
          const content = Buffer.from(file.content, file.encoding === "base64" ? "base64" : "utf8");
          const header = `blob ${content.length}\0`;
          return [file.path, createHash("sha1").update(header).update(content).digest("hex")];
        }
      }
    }),
  );
}

/** Whether two pull requests leave the same files with the same contents. */
export function sameResults(left: FileResults, right: FileResults): boolean {
  return (
    left.size > 0 &&
    left.size === right.size &&
    [...left].every(([path, result]) => right.get(path) === result)
  );
}
