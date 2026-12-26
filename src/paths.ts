import { matchesGlob } from "node:path/posix";

/** Every directory a path is in, from its own up to the root, each with a leading slash. */
function ancestors(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, index) => `/${parts.slice(0, parts.length - index).join("/")}`).concat("/");
}

/** Whether a repository path lies in one of the directories, which may be the globs `dependabot.yml` allows. */
export function isInside(path: string, directories: readonly string[]): boolean {
  return ancestors(path).some((ancestor) => directories.some((d) => sameDirectory(ancestor, d)));
}

/** Whether a directory is the one configured, or matches it as a glob. */
export function sameDirectory(directory: string, configured: string): boolean {
  return directory === configured || matchesGlob(directory, configured);
}
