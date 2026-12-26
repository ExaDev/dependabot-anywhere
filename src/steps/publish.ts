/** The last job: turns events into pull requests. It is the only one with write access, and runs no package code. */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { annotate, env, summarise } from "../actions.ts";
import { parseEventLines } from "../events.ts";
import { GitHubForge } from "../forge.ts";
import { GitHub } from "../github.ts";
import { decodePlan } from "../plan.ts";
import { publish } from "../publish.ts";

const plan = decodePlan(env("PLAN"));
if (plan.repository !== env("GITHUB_REPOSITORY"))
  throw new Error("The plan is for another repository");
const directory = env("EVENTS_DIRECTORY");
const forge = new GitHubForge(
  new GitHub(plan.repository, env("APP_TOKEN")),
  `${env("APP_SLUG")}[bot]`,
);

const { log, warnings, errors } = await publish(
  plan,
  async (entry, job) => {
    const file = join(directory, `events_${plan.prefix}_${entry.id}`, `${job.id}.jsonl`);
    if (!existsSync(file)) throw new Error("its update did not finish");
    return parseEventLines(await readFile(file, "utf8"));
  },
  forge,
);

for (const line of log) {
  annotate("notice", line);
  summarise(`- ${line.replaceAll(/[\r\n]+/g, " ")}`);
}
if (log.length === 0) summarise("Everything is up to date.");
for (const warning of warnings) annotate("warning", warning);
for (const error of errors) annotate("error", error);
if (errors.length > 0) process.exitCode = 1;
