import { z } from "zod";
import { fetchManifest } from "../src/images.ts";
import type { GitHub } from "../src/github.ts";
import { upstreamSchema, type Upstream } from "../src/upstream.ts";

const shaSchema = z.object({ sha: z.string() });
const releaseSchema = z.object({
  tag_name: z.string(),
  assets: z.array(z.object({ name: z.string(), digest: z.string().nullable() })),
});

export interface UpstreamRepositories {
  cli: Pick<GitHub, "request" | "list">;
  core: Pick<GitHub, "request" | "list">;
  proxy: Pick<GitHub, "request" | "list">;
  smokeTests: Pick<GitHub, "request" | "list">;
}

/** Whether upstream has published an x64 image under a tag. */
export type HasImage = (image: string) => Promise<boolean>;

export const hasImage: HasImage = async (image) => {
  try {
    await fetchManifest(image);
    return true;
  } catch {
    return false;
  }
};

/** Looks up the latest upstream releases, and the published x64 images that go with them. */
export async function latestUpstream(
  repositories: UpstreamRepositories,
  imageExists: HasImage,
): Promise<Upstream> {
  const { cli, core, proxy, smokeTests } = repositories;

  const cliRelease = await cli.request(releaseSchema, "GET", "/releases/latest");
  const checksum = (platform: string): string => {
    const name = `dependabot-${cliRelease.tag_name}-${platform}.tar.gz`;
    const digest = cliRelease.assets.find((asset) => asset.name === name)?.digest;
    if (digest?.startsWith("sha256:") !== true) throw new Error(`${name} has no SHA-256 digest`);
    return digest.slice("sha256:".length);
  };

  const coreRelease = await core.request(releaseSchema, "GET", "/releases/latest");
  const coreCommit = await core.request(shaSchema, "GET", `/commits/${coreRelease.tag_name}`);
  // Upstream builds images from commits, not releases, and skips a commit that only changes the version number.
  const history = await core.request(
    z.array(shaSchema),
    "GET",
    `/commits?sha=${coreCommit.sha}&per_page=20`,
  );
  const imageCommit = await firstWhere(
    history.map((commit) => commit.sha),
    (sha) => imageExists(`ghcr.io/dependabot/dependabot-updater-bundler:${sha}`),
  );
  if (imageCommit === undefined) {
    throw new Error(`No updater image is published for ${coreRelease.tag_name} or just before it`);
  }

  const tags = await proxy.request(
    z.array(z.object({ name: z.string(), commit: shaSchema })),
    "GET",
    "/tags?per_page=100",
  );
  const versions = tags
    .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag.name))
    .toSorted((a, b) => b.name.localeCompare(a.name, "en", { numeric: true }));
  const proxyTag = await firstWhere(versions, (tag) =>
    imageExists(`ghcr.io/dependabot/proxy:${tag.name}`),
  );
  if (proxyTag === undefined) throw new Error("No proxy version has a published image");

  const smokeCommit = await smokeTests.request(shaSchema, "GET", "/commits/main");

  return upstreamSchema.parse({
    cli: {
      version: cliRelease.tag_name,
      sha256: { "linux-amd64": checksum("linux-amd64"), "linux-arm64": checksum("linux-arm64") },
    },
    core: { version: coreRelease.tag_name, commit: coreCommit.sha, imageCommit },
    proxy: { version: proxyTag.name, commit: proxyTag.commit.sha },
    smokeTests: { commit: smokeCommit.sha },
  });
}

async function firstWhere<T>(
  items: readonly T[],
  matches: (item: T) => Promise<boolean>,
): Promise<T | undefined> {
  for (const item of items) if (await matches(item)) return item;
  return undefined;
}

/** One line for each upstream project that moved, for the pull request's description. */
export function describeChanges(from: Upstream, to: Upstream): string[] {
  const link = (repository: string, a: string, b: string): string =>
    `[compare](https://github.com/dependabot/${repository}/compare/${a}...${b})`;
  const lines: string[] = [];
  if (from.cli.version !== to.cli.version) {
    const compare = link("cli", from.cli.version, to.cli.version);
    lines.push(`- Dependabot CLI ${from.cli.version} to ${to.cli.version} (${compare})`);
  }
  if (from.core.version !== to.core.version) {
    const compare = link("dependabot-core", from.core.version, to.core.version);
    lines.push(`- Updaters ${from.core.version} to ${to.core.version} (${compare})`);
  }
  if (from.proxy.commit !== to.proxy.commit) {
    const compare = link("proxy", from.proxy.commit, to.proxy.commit);
    lines.push(`- Proxy ${from.proxy.version} to ${to.proxy.version} (${compare})`);
  }
  return lines;
}
