import { basename, dirname } from "node:path/posix";
import { z } from "zod";
import { normaliseDirectory } from "./config.ts";
import { ecosystems, type EcosystemName } from "./ecosystems.ts";
import type { Advisory } from "./job.ts";

/** The parts of a Dependabot alert that describe what to fix. */
export const alertSchema = z.object({
  dependency: z.object({
    package: z.object({ ecosystem: z.string(), name: z.string() }),
    manifest_path: z.string(),
  }),
  security_vulnerability: z.object({
    vulnerable_version_range: z.string(),
    first_patched_version: z.object({ identifier: z.string() }).nullable(),
  }),
});

export type Alert = z.infer<typeof alertSchema>;

export interface VulnerableDependency {
  name: string;
  /** The ecosystems whose updater could fix it, the likeliest from the manifest's name first. */
  ecosystems: EcosystemName[];
  directory: string;
  advisories: Advisory[];
}

/** Advisories name a registry, not a tool, so where several tools share one the manifest says which it is. */
const manifests: { ecosystem: EcosystemName; pattern: RegExp }[] = [
  { ecosystem: "bun", pattern: /^bun\.lockb?$/ },
  { ecosystem: "uv", pattern: /^uv\.lock$/ },
  { ecosystem: "gradle", pattern: /(?:\.gradle(?:\.kts)?|\.lockfile|\.versions\.toml)$/ },
  { ecosystem: "sbt", pattern: /\.sbt$/ },
];
const defaults: Partial<Record<string, EcosystemName>> = { npm: "npm", pip: "pip", maven: "maven" };

function candidates(advisoryEcosystem: string, manifest: string): EcosystemName[] {
  const names = ecosystems
    .filter((e) => "advisories" in e && e.advisories === advisoryEcosystem)
    .map((e) => e.name);
  const likeliest =
    manifests.find((m) => names.includes(m.ecosystem) && m.pattern.test(manifest))?.ecosystem ??
    defaults[advisoryEcosystem];
  return likeliest === undefined ? names : [likeliest, ...names.filter((n) => n !== likeliest)];
}

function directoryOf(alert: Alert): string {
  const manifest = alert.dependency.manifest_path;
  // Dependabot looks after workflow files from the directory above `.github`.
  return normaliseDirectory(dirname(manifest.replace(/(?:^|\/)\.github\/workflows\//, "/")));
}

/** Groups open alerts into the dependencies to update. Alerts with no fixed version are left out, since no update resolves them. */
export function vulnerableDependencies(alerts: readonly Alert[]): VulnerableDependency[] {
  const found = new Map<string, VulnerableDependency>();
  for (const alert of alerts) {
    const patched = alert.security_vulnerability.first_patched_version;
    if (patched === null) continue;
    const { ecosystem, name } = alert.dependency.package;
    const names = candidates(ecosystem, basename(alert.dependency.manifest_path));
    if (names.length === 0) continue;
    const directory = directoryOf(alert);
    const key = JSON.stringify([names[0], directory, name]);
    const dependency = found.get(key) ?? { name, ecosystems: names, directory, advisories: [] };
    dependency.advisories.push({
      "dependency-name": name,
      "affected-versions": [alert.security_vulnerability.vulnerable_version_range],
      "patched-versions": [patched.identifier],
      "unaffected-versions": [],
    });
    found.set(key, dependency);
  }
  return [...found.values()];
}
