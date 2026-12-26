import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import type { EcosystemName } from "./ecosystems.ts";
import type { Upstream } from "./upstream.ts";

const exec = promisify(execFile);

/** The repository, workflow and branch an arm64 image must have been built by. */
const publisher = {
  repository: "ExaDev/dependabot-anywhere",
  workflow: "ExaDev/dependabot-anywhere/.github/workflows/images.yml",
  ref: "refs/heads/main",
};
const registry = "ghcr.io/exadev/dependabot-anywhere";

/** An image reference that names its exact content: `<registry>/<repository>@sha256:<digest>`. */
export type PinnedImage = `${string}@sha256:${string}`;

export interface ImageTools {
  /** Resolves a tag to the digest of the manifest it names. */
  pin(image: string): Promise<PinnedImage>;
  /** Rejects unless the image was built by this repository's image workflow on its main branch. */
  verify(image: PinnedImage): Promise<void>;
}

/**
 * Chooses the images for a job and returns the CLI flags that select them.
 *
 * On x64 these are upstream's own images and the CLI checks their signatures. The CLI accepts no other publisher, so on arm64 its check has to be turned off; the images are verified here first, and passed by digest so that what was verified is what runs.
 */
export async function imageFlags(
  architecture: string,
  ecosystem: EcosystemName,
  upstream: Upstream,
  tools: ImageTools,
): Promise<string[]> {
  switch (architecture) {
    case "x64":
      return [
        "--updater-image",
        `ghcr.io/dependabot/dependabot-updater-${ecosystem}:${upstream.core.imageCommit}`,
        "--proxy-image",
        `ghcr.io/dependabot/proxy:${upstream.proxy.version}`,
      ];
    case "arm64": {
      const updater = await tools.pin(`${registry}/updater-${ecosystem}:${upstream.core.version}`);
      const proxy = await tools.pin(`${registry}/proxy:${upstream.proxy.version}`);
      await tools.verify(updater);
      await tools.verify(proxy);
      return ["--updater-image", updater, "--proxy-image", proxy, "--skip-image-verification"];
    }
    default:
      throw new Error(
        `There are no Dependabot images for ${architecture}; use an x64 or arm64 runner`,
      );
  }
}

/** Every image this repository publishes for the given upstream releases. */
export function publishedImages(upstream: Upstream, names: readonly EcosystemName[]): string[] {
  return [
    `${registry}/proxy:${upstream.proxy.version}`,
    `${registry}/updater-core:${upstream.core.version}`,
    ...names.map((name) => `${registry}/updater-${name}:${upstream.core.version}`),
  ];
}

const manifestTypes = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

const imagePattern =
  /^ghcr\.io\/(?<name>[a-z0-9/._-]+)(?::(?<tag>[\w.-]+)|@(?<digest>sha256:[0-9a-f]{64}))$/;

function parseImage(image: string): { name: string; reference: string } {
  const groups = imagePattern.exec(image)?.groups;
  const name = groups?.name;
  const reference = groups?.tag ?? groups?.digest;
  if (name === undefined || reference === undefined) {
    throw new Error(`Not a ghcr.io image: ${image}`);
  }
  return { name, reference };
}

/** Reads from GitHub's container registry without credentials, so it works only for public images. */
async function readRegistry(name: string, path: string): Promise<Buffer> {
  const tokenResponse = await fetch(
    `https://ghcr.io/token?service=ghcr.io&scope=repository:${name}:pull`,
  );
  if (!tokenResponse.ok) throw new Error(`${name} is not public: HTTP ${tokenResponse.status}`);
  const { token } = z.object({ token: z.string() }).parse(await tokenResponse.json());

  const response = await fetch(`https://ghcr.io/v2/${name}/${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: manifestTypes },
  });
  if (!response.ok) throw new Error(`Cannot read ${name}/${path}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/** Reads a public image's manifest. */
export function fetchManifest(image: string): Promise<Buffer> {
  const { name, reference } = parseImage(image);
  return readRegistry(name, `manifests/${reference}`);
}

/** Reads one of a public image's blobs, such as its configuration. */
export function fetchBlob(image: string, digest: string): Promise<Buffer> {
  return readRegistry(parseImage(image).name, `blobs/${digest}`);
}

export async function pinImage(image: string): Promise<PinnedImage> {
  // The digest is computed from the manifest's bytes, so it does not rest on what the registry says it is.
  const digest = createHash("sha256")
    .update(await fetchManifest(image))
    .digest("hex");
  return `ghcr.io/${parseImage(image).name}@sha256:${digest}`;
}

/** Verifies an image's build provenance with the GitHub CLI, which needs `GH_TOKEN` in the environment. */
export async function verifyImage(image: PinnedImage): Promise<void> {
  await exec("gh", [
    "attestation",
    "verify",
    `oci://${image}`,
    "--repo",
    publisher.repository,
    "--signer-workflow",
    publisher.workflow,
    "--source-ref",
    publisher.ref,
    "--deny-self-hosted-runners",
  ]);
}

export const imageTools: ImageTools = { pin: pinImage, verify: verifyImage };
