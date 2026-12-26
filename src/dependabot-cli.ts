import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEventLines, type EventLine } from "./events.ts";

export interface CliInput {
  job: object;
  /** The CLI expands `$NAME` in each value from the environment, once. Secrets go there, never in the value. */
  credentials: Record<string, unknown>[];
}

export interface CliRun {
  /** Path of the `dependabot` binary. */
  cli: string;
  input: CliInput;
  /** Extra flags for `dependabot update`. */
  flags: string[];
  env: NodeJS.ProcessEnv;
}

export interface CliResult {
  exitCode: number | null;
  events: EventLine[];
}

/** Runs one update job. The CLI's log goes to this process's standard error; its events are returned. */
export async function runDependabot(run: CliRun): Promise<CliResult> {
  const directory = await mkdtemp(join(tmpdir(), "dependabot-job-"));
  try {
    const file = join(directory, "job.json");
    await writeFile(file, JSON.stringify(run.input), { mode: 0o600 });
    const child = spawn(run.cli, ["update", "--file", file, ...run.flags], {
      env: run.env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    await once(child, "close");
    const events = parseEventLines(Buffer.concat(chunks).toString("utf8"));
    return { exitCode: child.exitCode, events };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
