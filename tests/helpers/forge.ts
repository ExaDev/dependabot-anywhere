import { resultsOf, type FileResults, type OtherPullRequest } from "../../src/duplicates.ts";
import type { Forge, ManagedPullRequest, NewPullRequest } from "../../src/forge.ts";
import { readMarker } from "../../src/marker.ts";
import type { FileChange } from "../../src/validate.ts";

interface StoredPullRequest extends NewPullRequest {
  number: number;
  state: "open" | "closed" | "merged";
  closedBy?: "app" | "person";
  editedByOthers: boolean;
  comments: string[];
  labels: string[];
}

/** A repository in memory. Like GitHub, it refuses a second open pull request from one branch. */
export class MemoryForge implements Forge {
  readonly pullRequests: StoredPullRequest[] = [];
  readonly branches = new Map<string, string>();
  /** Pull requests that somebody else raised. */
  others: (OtherPullRequest & { files: FileChange[]; comments: string[] })[] = [];
  readonly #files = new Map<string, FileChange[]>();
  readonly #commits = new Map<string, { tree: string; parents: string[] }>();
  #count = 0;

  defaultBranch(): Promise<string> {
    return Promise.resolve("main");
  }

  managedPullRequests(prefix: string): Promise<ManagedPullRequest[]> {
    return Promise.resolve(
      this.pullRequests.flatMap((pr) => {
        const marker = readMarker(pr.body);
        if (pr.state !== "open" || marker?.prefix !== prefix) return [];
        const headSha = this.branches.get(pr.head) ?? "";
        return [{ number: pr.number, headRef: pr.head, headSha, base: pr.base, marker }];
      }),
    );
  }

  otherPullRequests(): Promise<OtherPullRequest[]> {
    return Promise.resolve([...this.others]);
  }

  results(number: number): Promise<FileResults> {
    const other = this.others.find((pr) => pr.number === number);
    if (other !== undefined) return Promise.resolve(resultsOf(other.files));
    const head = this.branches.get(this.find(number).head) ?? "";
    return Promise.resolve(resultsOf(this.#files.get(head) ?? []));
  }

  declined(branch: string): Promise<boolean> {
    return Promise.resolve(
      this.pullRequests.some(
        (pr) => pr.head === branch && pr.state === "closed" && pr.closedBy === "person",
      ),
    );
  }

  editedByOthers(number: number): Promise<boolean> {
    return Promise.resolve(this.find(number).editedByOthers);
  }

  commit(parent: string, files: FileChange[]): Promise<{ sha: string; tree: string }> {
    this.#count += 1;
    const sha = `commit-${this.#count}`;
    const tree = JSON.stringify([parent, files]);
    this.#commits.set(sha, { tree, parents: [parent] });
    this.#files.set(sha, files);
    return Promise.resolve({ sha, tree });
  }

  treeAndParents(commit: string): Promise<{ tree: string; parents: string[] }> {
    const found = this.#commits.get(commit);
    return found === undefined ? Promise.reject(new Error(commit)) : Promise.resolve(found);
  }

  setBranch(branch: string, commit: string): Promise<void> {
    this.branches.set(branch, commit);
    return Promise.resolve();
  }

  deleteBranch(branch: string): Promise<void> {
    this.branches.delete(branch);
    return Promise.resolve();
  }

  open(pullRequest: NewPullRequest): Promise<number> {
    if (this.pullRequests.some((pr) => pr.state === "open" && pr.head === pullRequest.head)) {
      return Promise.reject(new Error("A pull request already exists"));
    }
    const number = this.pullRequests.length + 1;
    this.pullRequests.push({
      ...pullRequest,
      number,
      state: "open",
      editedByOthers: false,
      comments: [],
      labels: [],
    });
    return Promise.resolve(number);
  }

  edit(number: number, changes: { title: string; body: string }): Promise<void> {
    Object.assign(this.find(number), changes);
    return Promise.resolve();
  }

  comment(number: number, body: string): Promise<void> {
    (this.others.find((pr) => pr.number === number) ?? this.find(number)).comments.push(body);
    return Promise.resolve();
  }

  close(number: number): Promise<void> {
    if (this.others.some((pr) => pr.number === number)) {
      this.others = this.others.filter((pr) => pr.number !== number);
    } else {
      Object.assign(this.find(number), { state: "closed", closedBy: "app" });
    }
    return Promise.resolve();
  }

  label(number: number, labels: string[]): Promise<void> {
    this.find(number).labels.push(...labels);
    return Promise.resolve();
  }

  assign(): Promise<void> {
    return Promise.resolve();
  }

  find(number: number): StoredPullRequest {
    const found = this.pullRequests.find((pr) => pr.number === number);
    if (found === undefined) throw new Error(`No pull request ${number}`);
    return found;
  }

  get openNumbers(): number[] {
    return this.pullRequests.filter((pr) => pr.state === "open").map((pr) => pr.number);
  }
}
