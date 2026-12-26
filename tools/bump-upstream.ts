/**
 * Opens or updates the pull request that moves upstream.json to the latest upstream releases.
 *
 * Usage: APP_TOKEN=... APP_SLUG=... GITHUB_REPOSITORY=... GITHUB_SHA=... node tools/bump-upstream.ts [--dry-run]
 */
import { z } from "zod";
import { annotate, env } from "../src/actions.ts";
import { GitHubForge } from "../src/forge.ts";
import { GitHub } from "../src/github.ts";
import { readUpstream } from "../src/upstream.ts";
import { describeChanges, hasImage, latestUpstream } from "./upstream-releases.ts";

const branch = "upstream-bump";
const token = env("APP_TOKEN");
const upstream = (name: string): GitHub => new GitHub(`dependabot/${name}`, token);

const current = readUpstream();
const latest = await latestUpstream(
  {
    cli: upstream("cli"),
    core: upstream("dependabot-core"),
    proxy: upstream("proxy"),
    smokeTests: upstream("smoke-tests"),
  },
  hasImage,
);
const changes = describeChanges(current, latest);

if (changes.length === 0) {
  // New smoke tests alone do not change what is published, so they wait for the next release.
  annotate("notice", "Upstream has released nothing new");
} else if (process.argv.includes("--dry-run")) {
  console.log([...changes, JSON.stringify(latest, null, 2)].join("\n"));
} else {
  const github = new GitHub(env("GITHUB_REPOSITORY"), token);
  const forge = new GitHubForge(github, `${env("APP_SLUG")}[bot]`);
  const title = "feat: update Dependabot to its latest release";
  const body = [
    ...changes,
    "",
    "The image checks on this pull request build every updater from these versions and run a real update with each. They fail if a patch in `patches/` no longer applies, or if upstream has added an ecosystem that `src/ecosystems.ts` lacks.",
  ].join("\n");

  const parent = env("GITHUB_SHA");
  const content = `${JSON.stringify(latest, null, 2)}\n`;
  const commit = await forge.commit(
    parent,
    [{ path: "upstream.json", kind: "write", mode: "100644", content, encoding: "utf-8" }],
    title,
  );
  const owner = github.repository.split("/")[0] ?? "";
  const [open] = await github.list(
    z.object({ number: z.number(), head: z.object({ sha: z.string() }) }),
    `/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`,
  );
  const previous = open === undefined ? undefined : await forge.treeAndParents(open.head.sha);
  if (open !== undefined && previous?.tree === commit.tree && previous.parents.includes(parent)) {
    annotate("notice", `#${open.number} is already up to date`);
  } else if (open !== undefined && (await forge.editedByOthers(open.number))) {
    annotate("notice", `#${open.number} is left alone: someone else has committed to it`);
  } else {
    await forge.setBranch(branch, commit.sha);
    if (open === undefined) {
      const base = await forge.defaultBranch();
      const number = await forge.open({ title, body, head: branch, base });
      annotate("notice", `Opened #${number}`);
    } else {
      await forge.edit(open.number, { title, body });
      annotate("notice", `Updated #${open.number}`);
    }
  }
}
