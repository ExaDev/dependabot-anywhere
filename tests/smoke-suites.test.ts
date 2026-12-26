import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { ecosystemNames } from "../src/ecosystems.ts";
import { suitesSchema } from "../tools/smoke-suites.ts";

const suites = suitesSchema.parse(
  JSON.parse(readFileSync(new URL("../smoke/suites.json", import.meta.url), "utf8")),
);

it.each(ecosystemNames)("has a real update to run for %s", (name) => {
  const suite = suites[name];
  if ("fixture" in suite) {
    expect(existsSync(new URL(`../smoke/fixtures/${suite.fixture}`, import.meta.url))).toBe(true);
  } else {
    expect(suite.upstream).toMatch(/^smoke-.+\.yaml$/);
  }
});
