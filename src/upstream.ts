import { readFileSync } from "node:fs";
import { z } from "zod";

const sha1 = z.string().regex(/^[0-9a-f]{40}$/);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);

/** The upstream releases this version of the tool builds from and runs. */
export const upstreamSchema = z.strictObject({
  cli: z.strictObject({
    version: z.string().regex(/^v\d+\.\d+\.\d+$/),
    sha256: z.strictObject({ "linux-amd64": sha256, "linux-arm64": sha256 }),
  }),
  core: z.strictObject({
    version: z.string().regex(/^v\d+\.\d+\.\d+$/),
    commit: sha1,
    /** The commit upstream tagged its published x64 updater images with. */
    imageCommit: sha1,
  }),
  proxy: z.strictObject({ version: z.string().regex(/^v\d+\.\d+\.\d+$/), commit: sha1 }),
  smokeTests: z.strictObject({ commit: sha1 }),
});

export type Upstream = z.infer<typeof upstreamSchema>;

export const upstreamFile = new URL("../upstream.json", import.meta.url);

export function readUpstream(): Upstream {
  return upstreamSchema.parse(JSON.parse(readFileSync(upstreamFile, "utf8")));
}
