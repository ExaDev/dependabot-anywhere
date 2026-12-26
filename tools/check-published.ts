/**
 * Checks that images can be pulled without logging in, are for arm64 and pass the check consumers make.
 *
 * Usage: node tools/check-published.ts <image>...
 *        node tools/check-published.ts --all    every image this version of upstream.json needs
 */
import { z } from "zod";
import { ecosystemNames } from "../src/ecosystems.ts";
import { fetchBlob, fetchManifest, pinImage, publishedImages, verifyImage } from "../src/images.ts";
import { readUpstream } from "../src/upstream.ts";

const args = process.argv.slice(2);
const images = args[0] === "--all" ? publishedImages(readUpstream(), ecosystemNames) : args;
if (images.length === 0) throw new Error("Name at least one image, or --all");

const manifestSchema = z.object({ config: z.object({ digest: z.string() }) });
const configSchema = z.object({ os: z.string(), architecture: z.string() });

const failures: string[] = [];
for (const image of images) {
  try {
    const manifest = manifestSchema.parse(
      JSON.parse((await fetchManifest(image)).toString("utf8")),
    );
    const blob = await fetchBlob(image, manifest.config.digest);
    const { os, architecture } = configSchema.parse(JSON.parse(blob.toString("utf8")));
    if (`${os}/${architecture}` !== "linux/arm64") throw new Error(`is for ${os}/${architecture}`);
    const pinned = await pinImage(image);
    await verifyImage(pinned);
    console.log(`public, linux/arm64, attested: ${image} ${pinned.slice(pinned.indexOf("@") + 1)}`);
  } catch (error) {
    failures.push(`${image}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
if (failures.length > 0) {
  throw new Error(`${failures.length} of ${images.length} failed:\n${failures.join("\n")}`);
}
console.log(`${images.length} images checked`);
