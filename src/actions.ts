import { appendFileSync } from "node:fs";
import { z } from "zod";

/** Reads a required environment variable. */
export function env(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
}

export function setOutput(name: string, value: string): void {
  if (value.includes("\n")) throw new Error(`The output ${name} must be one line`);
  appendFileSync(env("GITHUB_OUTPUT"), `${name}=${value}\n`);
}

/** Writes a workflow command. Its message is escaped, so text from an update cannot start another one. */
export function annotate(level: "notice" | "warning" | "error", message: string): void {
  const escaped = message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  console.log(`::${level}::${escaped}`);
}

export function summarise(markdown: string): void {
  appendFileSync(env("GITHUB_STEP_SUMMARY"), `${markdown}\n`);
}

/** Parses the JSON object of registry secrets a caller may pass. */
export function parseSecrets(text: string | undefined): Record<string, string> {
  if (text === undefined || text === "") return {};
  try {
    return z.record(z.string(), z.string()).parse(JSON.parse(text));
  } catch {
    // The parser's own message would quote the secrets.
    throw new Error("registry-secrets must be a JSON object of strings");
  }
}
