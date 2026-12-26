import { createHash } from "node:crypto";
import type { UpdatedDependency } from "./events.ts";
import type { PlanEntry } from "./plan.ts";

/**
 * Names the branch for an update. The same update always gets the same name, which is what stops a second run from opening a duplicate.
 *
 * The shape follows Dependabot's own: prefix, package manager, directory, target branch, then the dependency and its version.
 */
export function branchName(
  entry: PlanEntry,
  prefix: string,
  directory: string,
  targetsDefault: boolean,
  dependencies: readonly UpdatedDependency[],
  group: string | undefined,
): string {
  const [first, ...others] = dependencies;
  if (first === undefined) throw new Error("An update without dependencies has no branch name");
  const name =
    group !== undefined
      ? `${group}-${digestOf(dependencies)}`
      : others.length > 0
        ? `multi-${digestOf(dependencies)}`
        : `${first.name.replaceAll(/[:[\]]/g, "-").replaceAll("@", "")}-${versionSuffix(first)}`;
  const segments = [
    entry.packageManager,
    directory,
    ...(targetsDefault ? [] : [entry.targetBranch]),
    name,
  ];

  const { separator, maxLength } = entry.settings;
  const content = segments
    .join("/")
    .replaceAll(" ", "-")
    .replaceAll(/[^A-Za-z0-9/_.(){}-]/g, "")
    // Git allows no "..", and no part of a name that starts with a dot or ends in ".lock".
    .replaceAll(/\.{2,}/g, ".")
    .replaceAll(/\.+(?=\/|$)/g, "")
    .replaceAll(/\/{2,}/g, "/")
    .replaceAll(/(^|\/)\./g, "$1dot-")
    .replaceAll(/\.lock(?=\/|$)/g, "-lock")
    .replace(/\/$/, "")
    .replaceAll("/", separator);
  return `${prefix}${separator}${shorten(content, maxLength - prefix.length - 1)}`;
}

function shorten(text: string, length: number): string {
  if (text.length <= length) return text;
  const hash = createHash("sha256").update(text).digest("hex").slice(0, 10);
  return `${text.slice(0, Math.max(0, length - hash.length - 1))}-${hash}`;
}

function digestOf(dependencies: readonly UpdatedDependency[]): string {
  const parts = dependencies.map((d) => `${d.name}@${d.directory ?? ""}-${versionSuffix(d)}`);
  return createHash("sha256").update(parts.toSorted().join(",")).digest("hex").slice(0, 10);
}

function versionSuffix(dependency: UpdatedDependency): string {
  if (dependency.removed === true) return "removed";
  const requirements = dependency.requirements ?? [];
  const ref = only(requirements.map((r) => r.source?.ref));
  const previousRef = only((dependency["previous-requirements"] ?? []).map((r) => r.source?.ref));
  const { version } = dependency;
  if (version === undefined || /^[0-9a-f]{40}$/.test(version)) {
    if (ref !== undefined && ref !== previousRef) return ref;
    if (version !== undefined) return version.slice(0, 7);
    return requirementSuffix(requirements.map((r) => r.requirement ?? "").join(","));
  }
  if (version === dependency["previous-version"]) {
    // A container image rebuilt under the same tag differs only in its digest.
    const digest = only(requirements.map((r) => r.source?.digest));
    if (digest !== undefined) return digest.replace(/^sha256:/, "").slice(0, 7);
  }
  return version;
}

function only(values: (string | undefined)[]): string | undefined {
  const unique = [...new Set(values.filter((value) => value !== undefined))];
  return unique.length === 1 ? unique[0] : undefined;
}

function requirementSuffix(requirement: string): string {
  return requirement
    .replaceAll(" ", "")
    .replaceAll(">=", "gte-")
    .replaceAll("<=", "lte-")
    .replaceAll("~>", "tw-")
    .replaceAll("^", "tw-")
    .replaceAll("~", "approx-")
    .replaceAll("||", "-or-")
    .replaceAll(">", "gt-")
    .replaceAll("<", "lt-")
    .replaceAll(/=+/g, "eq-")
    .replaceAll("*", "star")
    .replaceAll(",", "-and-");
}
