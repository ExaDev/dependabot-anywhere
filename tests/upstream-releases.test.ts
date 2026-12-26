import { expect, it } from "vitest";
import type { z } from "zod";
import { readUpstream } from "../src/upstream.ts";
import { describeChanges, latestUpstream } from "../tools/upstream-releases.ts";

const sha = (digit: string) => digit.repeat(40);
const digest = `sha256:${"d".repeat(64)}`;

function repository(responses: Record<string, unknown>) {
  const request = <T extends z.ZodType>(schema: T, _: string, path: string) =>
    Promise.resolve(schema.parse(responses[path]));
  return { request, list: () => Promise.reject(new Error("not used")) };
}

const repositories = {
  cli: repository({
    "/releases/latest": {
      tag_name: "v9.0.0",
      assets: ["linux-amd64", "linux-arm64"].map((platform) => ({
        name: `dependabot-v9.0.0-${platform}.tar.gz`,
        digest,
      })),
    },
  }),
  core: repository({
    "/releases/latest": { tag_name: "v9.1.0", assets: [] },
    "/commits/v9.1.0": { sha: sha("1") },
    [`/commits?sha=${sha("1")}&per_page=20`]: [{ sha: sha("1") }, { sha: sha("2") }],
  }),
  proxy: repository({
    "/tags?per_page=100": [
      { name: "v2.0.9", commit: { sha: sha("3") } },
      { name: "v2.0.10", commit: { sha: sha("4") } },
      { name: "v2.0.11", commit: { sha: sha("5") } },
    ],
  }),
  smokeTests: repository({ "/commits/main": { sha: sha("6") } }),
};

it("pins only versions whose x64 images upstream has published", async () => {
  const unpublished = [`dependabot-updater-bundler:${sha("1")}`, "proxy:v2.0.11"];
  const latest = await latestUpstream(repositories, (image) =>
    Promise.resolve(!unpublished.some((name) => image.endsWith(name))),
  );
  expect(latest.core).toEqual({ version: "v9.1.0", commit: sha("1"), imageCommit: sha("2") });
  expect(latest.proxy).toEqual({ version: "v2.0.10", commit: sha("4") });
  expect(describeChanges(readUpstream(), latest)).toHaveLength(3);
});

it("reports nothing when nothing has moved", () => {
  expect(describeChanges(readUpstream(), readUpstream())).toEqual([]);
});
