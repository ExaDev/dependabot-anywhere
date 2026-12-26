/**
 * Every ecosystem upstream publishes an updater for.
 *
 * `name` is both the `package-ecosystem` value in `dependabot.yml` and the suffix of the updater image; `packageManager` is what the job definition calls it. `advisories` is the ecosystem name on GitHub's advisories, for the ecosystems that have them.
 */
export const ecosystems = [
  { name: "apm", packageManager: "apm" },
  { name: "bazel", packageManager: "bazel" },
  { name: "bun", packageManager: "bun", advisories: "npm" },
  { name: "bundler", packageManager: "bundler", advisories: "rubygems" },
  { name: "cargo", packageManager: "cargo", advisories: "rust" },
  { name: "composer", packageManager: "composer", advisories: "composer" },
  { name: "conda", packageManager: "conda" },
  { name: "deno", packageManager: "deno" },
  { name: "devcontainers", packageManager: "devcontainers" },
  { name: "docker", packageManager: "docker" },
  { name: "docker-compose", packageManager: "docker_compose" },
  { name: "dotnet-sdk", packageManager: "dotnet_sdk" },
  { name: "elm", packageManager: "elm" },
  { name: "github-actions", packageManager: "github_actions", advisories: "actions" },
  { name: "gitsubmodule", packageManager: "submodules" },
  { name: "gomod", packageManager: "go_modules", advisories: "go" },
  { name: "gradle", packageManager: "gradle", advisories: "maven" },
  { name: "helm", packageManager: "helm" },
  { name: "julia", packageManager: "julia" },
  { name: "maven", packageManager: "maven", advisories: "maven" },
  { name: "mix", packageManager: "hex", advisories: "erlang" },
  { name: "nix", packageManager: "nix" },
  { name: "npm", packageManager: "npm_and_yarn", advisories: "npm" },
  { name: "nuget", packageManager: "nuget", advisories: "nuget" },
  { name: "opentofu", packageManager: "opentofu" },
  { name: "pip", packageManager: "pip", advisories: "pip" },
  { name: "pre-commit", packageManager: "pre_commit" },
  { name: "pub", packageManager: "pub", advisories: "pub" },
  { name: "rust-toolchain", packageManager: "rust_toolchain" },
  { name: "sbt", packageManager: "sbt", advisories: "maven" },
  { name: "swift", packageManager: "swift", advisories: "swift" },
  { name: "terraform", packageManager: "terraform" },
  { name: "uv", packageManager: "uv", advisories: "pip" },
  { name: "vcpkg", packageManager: "vcpkg" },
] as const satisfies readonly { name: string; packageManager: string; advisories?: string }[];

export type EcosystemName = (typeof ecosystems)[number]["name"];

export const ecosystemNames = ecosystems.map((ecosystem) => ecosystem.name);

export function ecosystemByName(name: EcosystemName): (typeof ecosystems)[number] {
  const found = ecosystems.find((ecosystem) => ecosystem.name === name);
  if (found === undefined) throw new Error(`Unknown ecosystem: ${name}`);
  return found;
}
