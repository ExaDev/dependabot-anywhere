import { describe, expect, it } from "vitest";
import {
  imageFlags,
  pinImage,
  verifyImage,
  type ImageTools,
  type PinnedImage,
} from "../src/images.ts";
import { readUpstream } from "../src/upstream.ts";

const upstream = readUpstream();
const digest = "a".repeat(64);

function recordingTools(
  verify: (image: PinnedImage) => Promise<void>,
): ImageTools & { verified: string[] } {
  const verified: string[] = [];
  return {
    verified,
    pin: (image) => {
      const pinned: PinnedImage = `${image.replace(/:[^:]+$/, "")}@sha256:${digest}`;
      return Promise.resolve(pinned);
    },
    verify: async (image) => {
      await verify(image);
      verified.push(image);
    },
  };
}

describe("on arm64", () => {
  it("verifies both images and runs exactly the digests it verified", async () => {
    const tools = recordingTools(() => Promise.resolve());
    const flags = await imageFlags("arm64", "npm", upstream, tools);
    const updater = `ghcr.io/exadev/dependabot-anywhere/updater-npm@sha256:${digest}`;
    const proxy = `ghcr.io/exadev/dependabot-anywhere/proxy@sha256:${digest}`;
    expect(tools.verified.toSorted()).toEqual([proxy, updater]);
    expect(flags).toEqual([
      "--updater-image",
      updater,
      "--proxy-image",
      proxy,
      "--skip-image-verification",
    ]);
  });

  it.each(["updater-npm", "proxy"])(
    "refuses to run when the %s image is not attested",
    async (name) => {
      const tools = recordingTools((image) =>
        image.includes(`/${name}@`)
          ? Promise.reject(new Error("no attestations found"))
          : Promise.resolve(),
      );
      await expect(imageFlags("arm64", "npm", upstream, tools)).rejects.toThrow(
        "no attestations found",
      );
    },
  );
});

it("leaves verification to the CLI on x64, with upstream's images", async () => {
  const tools = recordingTools(() => Promise.reject(new Error("must not be called")));
  const flags = await imageFlags("x64", "npm", upstream, tools);
  expect(flags).toEqual([
    "--updater-image",
    `ghcr.io/dependabot/dependabot-updater-npm:${upstream.core.imageCommit}`,
    "--proxy-image",
    `ghcr.io/dependabot/proxy:${upstream.proxy.version}`,
  ]);
});

it("refuses an architecture that has no images", async () => {
  const tools = recordingTools(() => Promise.resolve());
  await expect(imageFlags("riscv64", "npm", upstream, tools)).rejects.toThrow("riscv64");
});

// These call GitHub's registry and attestation API with the real `gh`, so they need the network and GH_TOKEN.
describe.runIf(process.env.GH_TOKEN !== undefined)("the real attestation check", () => {
  it("refuses a real image that another repository built and attested", async () => {
    const foreign = await pinImage(`ghcr.io/dependabot/proxy:${upstream.proxy.version}`);
    await expect(verifyImage(foreign)).rejects.toThrow(/attestation/i);
  }, 60_000);

  it("refuses a digest nobody attested", async () => {
    const altered: PinnedImage = `ghcr.io/dependabot/proxy@sha256:${digest}`;
    await expect(verifyImage(altered)).rejects.toThrow();
  }, 60_000);
});
