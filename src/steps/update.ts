/** The second job: runs Dependabot, and with it third-party package code. It holds a read-only token and leaves only event files. */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { annotate, env, parseSecrets } from "../actions.ts";
import { registryCredentials } from "../credentials.ts";
import { runDependabot } from "../dependabot-cli.ts";
import { onlyExpectedReports, publishedEvents } from "../events.ts";
import { imageFlags, imageTools } from "../images.ts";
import { decodePlan, eventsFile } from "../plan.ts";
import { readUpstream } from "../upstream.ts";

const id = env("ENTRY");
const entry = decodePlan(env("PLAN")).entries.find((candidate) => candidate.id === id);
if (entry === undefined) throw new Error(`The plan has no entry ${id}`);

const images = await imageFlags(process.arch, entry.ecosystem, readUpstream(), imageTools);
const secrets = parseSecrets(process.env.REGISTRY_SECRETS);
const { credentials, environment } = registryCredentials(entry.registries, secrets);

const cliEnvironment: NodeJS.ProcessEnv = {
  ...environment,
  LOCAL_GITHUB_ACCESS_TOKEN: env("GITHUB_TOKEN"),
};
// The CLI needs these to find Docker and its configuration. Nothing else of the job's environment is passed on.
for (const name of ["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONFIG", "DOCKER_CONTEXT", "TMPDIR"]) {
  const value = process.env[name];
  if (value !== undefined) cliEnvironment[name] = value;
}

const directory = env("EVENTS_DIRECTORY");
await mkdir(directory, { recursive: true });
let failures = 0;
for (const job of entry.jobs) {
  console.log(`::group::${entry.id} job ${job.id} (${job.kind})`);
  const result = await runDependabot({
    cli: env("DEPENDABOT_CLI"),
    input: {
      job: job.definition,
      credentials: [
        {
          type: "git_source",
          host: "github.com",
          username: "x-access-token",
          password: "$LOCAL_GITHUB_ACCESS_TOKEN",
        },
        ...credentials,
      ],
    },
    flags: [...images, "--timeout", env("JOB_TIMEOUT")],
    env: cliEnvironment,
  });
  console.log("::endgroup::");
  const events = result.events.filter((event) => publishedEvents.has(event.type));
  await writeFile(
    join(directory, eventsFile(entry, job)),
    events.map((event) => `${JSON.stringify(event)}\n`).join(""),
  );
  if (result.exitCode !== 0 && !onlyExpectedReports(result.events)) {
    failures += 1;
    annotate(
      "error",
      `${entry.id} job ${job.id}: Dependabot exited with ${String(result.exitCode)}`,
    );
  }
}
// The files are uploaded even so, because the other jobs' updates are still good.
if (failures > 0) process.exitCode = 1;
