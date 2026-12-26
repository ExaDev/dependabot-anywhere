/**
 * Fails when upstream's published images and the ecosystem table in this repository differ.
 *
 * Usage: node tools/check-ecosystems.ts '<JSON array of image names>'
 */
import { z } from "zod";
import { ecosystemNames } from "../src/ecosystems.ts";

const upstream = new Set(z.array(z.string()).parse(JSON.parse(process.argv[2] ?? "")));
const known = new Set<string>(ecosystemNames);
const missing = [...upstream.difference(known)];
const extra = [...known.difference(upstream)];
if (missing.length > 0 || extra.length > 0) {
  throw new Error(
    `src/ecosystems.ts lacks [${missing.join(", ")}] and has [${extra.join(", ")}], which upstream does not publish`,
  );
}
console.log(`${known.size} ecosystems match upstream`);
