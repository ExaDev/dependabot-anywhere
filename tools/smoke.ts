/**
 * Runs a real update with a freshly built updater image and checks that it proposes a pull request.
 *
 * Usage: node tools/smoke.ts --ecosystem <name> --updater-image <image> --proxy-image <image> --cli <path> --smoke-tests <directory>
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parse } from "yaml";
import { z } from "zod";
import { runDependabot, type CliInput } from "../src/dependabot-cli.ts";
import { ecosystemByName, ecosystemNames } from "../src/ecosystems.ts";
import { suitesSchema } from "./smoke-suites.ts";

const root = new URL("../", import.meta.url);

const errorSchema = z.object({ "error-type": z.string() });
const upstreamSuiteSchema = z.object({
  input: z.object({ job: z.looseObject({}) }),
  output: z.array(z.object({ type: z.string(), expect: z.object({ data: z.unknown() }) })),
});

const { values } = parseArgs({
  options: {
    ecosystem: { type: "string" },
    "updater-image": { type: "string" },
    "proxy-image": { type: "string" },
    cli: { type: "string" },
    "smoke-tests": { type: "string" },
  },
});
const args = z
  .object({
    ecosystem: z.enum(ecosystemNames),
    "updater-image": z.string(),
    "proxy-image": z.string(),
    cli: z.string(),
    "smoke-tests": z.string(),
  })
  .parse(values);

const suites = suitesSchema.parse(
  JSON.parse(await readFile(new URL("smoke/suites.json", root), "utf8")),
);
const suite = suites[args.ecosystem];

interface Suite {
  job: CliInput["job"];
  flags: string[];
  /** The errors upstream recorded for this update, sorted. Some of its test projects hold a dependency that cannot be updated. */
  errors: string[];
}

function errorTypes(events: { type: string; data: unknown }[]): string[] {
  return events
    .filter((event) => event.type.startsWith("record_update_job_") && event.type.endsWith("error"))
    .map((event) => errorSchema.parse(event.data)["error-type"])
    .sort();
}

async function loadSuite(): Promise<Suite> {
  if ("upstream" in suite) {
    const file = join(args["smoke-tests"], "tests", suite.upstream);
    const { input, output } = upstreamSuiteSchema.parse(parse(await readFile(file, "utf8")));
    const errors = errorTypes(output.map(({ type, expect }) => ({ type, data: expect.data })));
    return { job: input.job, flags: [], errors };
  }
  return {
    job: {
      "package-manager": ecosystemByName(args.ecosystem).packageManager,
      "allowed-updates": [{ "update-type": "all" }],
      source: { provider: "github", repo: "ExaDev/dependabot-anywhere", directory: "/" },
    },
    flags: ["--local", fileURLToPath(new URL(`smoke/fixtures/${suite.fixture}`, root))],
    errors: [],
  };
}

const { job, flags, errors: expectedErrors } = await loadSuite();
async function attemptUpdate(): Promise<void> {
  const result = await runDependabot({
    cli: args.cli,
    input: {
      job,
      credentials: [
        {
          type: "git_source",
          host: "github.com",
          username: "x-access-token",
          password: "$LOCAL_GITHUB_ACCESS_TOKEN",
        },
      ],
    },
    flags: [
      ...flags,
      "--updater-image",
      args["updater-image"],
      "--proxy-image",
      args["proxy-image"],
      // These images were built by this job and are not published or attested yet.
      "--skip-image-verification",
      "--pull=false",
    ],
    env: process.env,
  });

  const counts = Map.groupBy(result.events, (event) => event.type);
  for (const [type, events] of counts) console.log(`${type}: ${events.length}`);
  const errors = errorTypes(result.events);
  if (JSON.stringify(errors) !== JSON.stringify(expectedErrors)) {
    throw new Error(`Expected the errors [${expectedErrors.join()}] and got [${errors.join()}]`);
  }
  // The updater exits with a failure when it has reported an error.
  if (result.exitCode !== 0 && errors.length === 0) {
    throw new Error(`The updater exited with ${String(result.exitCode)}`);
  }
  const pullRequests = counts.get("create_pull_request") ?? [];
  if (pullRequests.length === 0) throw new Error("The updater proposed no pull request");
  for (const { data } of pullRequests) {
    console.log(z.object({ "pr-title": z.string() }).parse(data)["pr-title"]);
  }
}

// The update downloads from live registries, and some of upstream's tools now and then drop a connection of their own.
// An image that does not work fails every attempt.
const attempts = 3;
for (let attempt = 1; ; attempt += 1) {
  try {
    await attemptUpdate();
    break;
  } catch (error) {
    if (attempt === attempts) throw error;
    console.log(`::warning::Attempt ${attempt} of ${attempts}: ${String(error)}`);
  }
}
