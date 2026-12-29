import { z } from "zod";
import type { FileResults, OtherPullRequest } from "./duplicates.ts";
import { GitHub, GitHubError } from "./github.ts";
import type { OpenPullRequest } from "./job.ts";
import { readMarker } from "./marker.ts";
import type { FileChange } from "./validate.ts";

/** An open pull request this workflow raised. */
export interface ManagedPullRequest extends OpenPullRequest {
  base: string;
}

export interface NewPullRequest {
  title: string;
  body: string;
  head: string;
  base: string;
}

/** What publishing needs from the code host. */
export interface Forge {
  defaultBranch(): Promise<string>;
  /** Open pull requests from this repository, raised by the App under the given branch prefix. */
  managedPullRequests(prefix: string): Promise<ManagedPullRequest[]>;
  /** Open pull requests from this repository that the App did not raise. */
  otherPullRequests(): Promise<OtherPullRequest[]>;
  /** What a pull request does to each file. */
  results(pullRequest: number): Promise<FileResults>;
  /** Whether a person closed a pull request from this branch without merging it. */
  declined(branch: string): Promise<boolean>;
  /** Whether anyone but the App has committed to the pull request. */
  editedByOthers(pullRequest: number): Promise<boolean>;
  /** Creates a signed commit on top of `parent` and returns it with its tree. */
  commit(
    parent: string,
    files: FileChange[],
    message: string,
  ): Promise<{ sha: string; tree: string }>;
  treeAndParents(commit: string): Promise<{ tree: string; parents: string[] }>;
  /** Points a branch at a commit, creating the branch or moving it as needed. */
  setBranch(branch: string, commit: string): Promise<void>;
  deleteBranch(branch: string): Promise<void>;
  open(pullRequest: NewPullRequest): Promise<number>;
  edit(pullRequest: number, changes: { title: string; body: string }): Promise<void>;
  comment(pullRequest: number, body: string): Promise<void>;
  close(pullRequest: number): Promise<void>;
  /** Adds the labels the repository has, creating the ones marked as defaults. */
  label(pullRequest: number, labels: string[], create: boolean): Promise<void>;
  assign(pullRequest: number, assignees: string[], milestone: number | undefined): Promise<void>;
}

const user = z.object({ login: z.string() }).nullable();
const shaSchema = z.object({ sha: z.string() });

export const pullRequestSchema = z.object({
  number: z.number(),
  body: z.string().nullable(),
  user,
  merged_at: z.string().nullable(),
  head: z.object({
    ref: z.string(),
    sha: z.string(),
    repo: z.object({ full_name: z.string() }).nullable(),
  }),
  base: z.object({ ref: z.string() }),
});

export type PullRequest = z.infer<typeof pullRequestSchema>;

/**
 * Picks out the pull requests raised under a prefix. Anyone can open a pull request from a fork with a copied description, so the head has to be a branch of this repository and the author the App.
 */
export function selectManaged(
  pullRequests: readonly PullRequest[],
  repository: string,
  prefix: string,
  isAuthor: (login: string) => boolean,
): ManagedPullRequest[] {
  return pullRequests.flatMap((pr) => {
    const marker = readMarker(pr.body ?? "");
    const ours =
      marker?.prefix === prefix &&
      pr.user !== null &&
      isAuthor(pr.user.login) &&
      pr.head.repo?.full_name.toLowerCase() === repository.toLowerCase() &&
      pr.head.ref.startsWith(prefix);
    return ours
      ? [
          {
            number: pr.number,
            headRef: pr.head.ref,
            headSha: pr.head.sha,
            base: pr.base.ref,
            marker,
          },
        ]
      : [];
  });
}

/**
 * Picks out the pull requests that could already hold an update. One from a fork is left out, because anybody could open it to hold an update back and change it afterwards.
 */
export function selectOthers(
  pullRequests: readonly PullRequest[],
  repository: string,
  login: string,
): OtherPullRequest[] {
  return pullRequests.flatMap((pr) =>
    pr.user !== null &&
    pr.user.login !== login &&
    pr.head.repo?.full_name.toLowerCase() === repository.toLowerCase()
      ? [{ number: pr.number, base: pr.base.ref, author: pr.user.login }]
      : [],
  );
}

const encodePath = (branch: string): string => branch.split("/").map(encodeURIComponent).join("/");

export class GitHubForge implements Forge {
  readonly #github: GitHub;
  readonly #login: string;

  /** `login` is the App's user, `<slug>[bot]`. */
  constructor(github: GitHub, login: string) {
    this.#github = github;
    this.#login = login;
  }

  async defaultBranch(): Promise<string> {
    const schema = z.object({ default_branch: z.string() });
    return (await this.#github.request(schema, "GET", "")).default_branch;
  }

  async managedPullRequests(prefix: string): Promise<ManagedPullRequest[]> {
    const open = await this.#github.list(pullRequestSchema, "/pulls?state=open&per_page=100");
    return selectManaged(open, this.#github.repository, prefix, (login) => login === this.#login);
  }

  async otherPullRequests(): Promise<OtherPullRequest[]> {
    const open = await this.#github.list(pullRequestSchema, "/pulls?state=open&per_page=100");
    return selectOthers(open, this.#github.repository, this.#login);
  }

  async results(pullRequest: number): Promise<FileResults> {
    const files = await this.#github.list(
      z.object({ filename: z.string(), status: z.string(), sha: z.string().nullable() }),
      `/pulls/${pullRequest}/files?per_page=100`,
    );
    return new Map(
      files.map((file) => [
        file.filename,
        file.status === "removed" ? "deleted" : (file.sha ?? `unknown in #${pullRequest}`),
      ]),
    );
  }

  async declined(branch: string): Promise<boolean> {
    const owner = this.#github.repository.split("/")[0] ?? "";
    const head = encodeURIComponent(`${owner}:${branch}`);
    const closed = await this.#github.list(
      pullRequestSchema,
      `/pulls?state=closed&head=${head}&per_page=100`,
    );
    for (const pr of closed) {
      if (pr.merged_at !== null || pr.user?.login !== this.#login) continue;
      const issue = await this.#github.request(
        z.object({ closed_by: user.optional() }),
        "GET",
        `/issues/${pr.number}`,
      );
      if (issue.closed_by?.login !== this.#login) return true;
    }
    return false;
  }

  async editedByOthers(pullRequest: number): Promise<boolean> {
    const commits = await this.#github.list(
      z.object({ author: user }),
      `/pulls/${pullRequest}/commits?per_page=100`,
    );
    return commits.some((commit) => commit.author?.login !== this.#login);
  }

  async commit(
    parent: string,
    files: FileChange[],
    message: string,
  ): Promise<{ sha: string; tree: string }> {
    const tree = [];
    for (const file of files) tree.push(await this.#treeEntry(file));
    const { tree: base } = await this.treeAndParents(parent);
    const created = await this.#github.request(shaSchema, "POST", "/git/trees", {
      base_tree: base,
      tree,
    });
    // GitHub signs a commit an App creates, as long as the request names no author or committer.
    const commit = await this.#github.request(shaSchema, "POST", "/git/commits", {
      message,
      tree: created.sha,
      parents: [parent],
    });
    return { sha: commit.sha, tree: created.sha };
  }

  async #treeEntry(file: FileChange): Promise<Record<string, unknown>> {
    switch (file.kind) {
      case "delete":
        return { path: file.path, mode: "100644", type: "blob", sha: null };
      case "submodule":
        return { path: file.path, mode: "160000", type: "commit", sha: file.commit };
      case "write": {
        const { sha } = await this.#github.request(shaSchema, "POST", "/git/blobs", {
          content: file.content,
          encoding: file.encoding,
        });
        return { path: file.path, mode: file.mode, type: "blob", sha };
      }
    }
  }

  async treeAndParents(commit: string): Promise<{ tree: string; parents: string[] }> {
    const schema = z.object({ tree: shaSchema, parents: z.array(shaSchema) });
    const { tree, parents } = await this.#github.request(schema, "GET", `/git/commits/${commit}`);
    return { tree: tree.sha, parents: parents.map((parent) => parent.sha) };
  }

  async setBranch(branch: string, commit: string): Promise<void> {
    try {
      await this.#github.send("POST", "/git/refs", { ref: `refs/heads/${branch}`, sha: commit });
    } catch (error) {
      // 422 is GitHub's answer when the branch exists, for instance because its pull request was closed.
      if (!(error instanceof GitHubError) || error.status !== 422) throw error;
      await this.#github.send("PATCH", `/git/refs/heads/${encodePath(branch)}`, {
        sha: commit,
        force: true,
      });
    }
  }

  async deleteBranch(branch: string): Promise<void> {
    await this.#github.send("DELETE", `/git/refs/heads/${encodePath(branch)}`);
  }

  async open(pullRequest: NewPullRequest): Promise<number> {
    const schema = z.object({ number: z.number() });
    return (await this.#github.request(schema, "POST", "/pulls", pullRequest)).number;
  }

  async edit(pullRequest: number, changes: { title: string; body: string }): Promise<void> {
    await this.#github.send("PATCH", `/pulls/${pullRequest}`, changes);
  }

  async comment(pullRequest: number, body: string): Promise<void> {
    await this.#github.send("POST", `/issues/${pullRequest}/comments`, { body });
  }

  async close(pullRequest: number): Promise<void> {
    await this.#github.send("PATCH", `/pulls/${pullRequest}`, { state: "closed" });
  }

  async label(pullRequest: number, labels: string[], create: boolean): Promise<void> {
    const existing = await this.#github.list(
      z.object({ name: z.string() }),
      "/labels?per_page=100",
    );
    const names = new Set(existing.map((label) => label.name.toLowerCase()));
    const missing = labels.filter((label) => !names.has(label.toLowerCase()));
    if (create) {
      for (const name of missing)
        await this.#github.send("POST", "/labels", { name, color: "0366d6" });
    }
    const usable = create ? labels : labels.filter((label) => names.has(label.toLowerCase()));
    if (usable.length === 0) return;
    await this.#github.send("POST", `/issues/${pullRequest}/labels`, { labels: usable });
  }

  async assign(
    pullRequest: number,
    assignees: string[],
    milestone: number | undefined,
  ): Promise<void> {
    if (assignees.length === 0 && milestone === undefined) return;
    await this.#github.send("PATCH", `/issues/${pullRequest}`, {
      ...(assignees.length === 0 ? {} : { assignees }),
      ...(milestone === undefined ? {} : { milestone }),
    });
  }
}
