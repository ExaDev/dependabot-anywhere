/**
 * Turns the registries from `dependabot.yml` into credentials for the CLI.
 *
 * A registry names its secrets as `${{ secrets.NAME }}`. The CLI passes credentials only to its proxy, but writes its input to a file, so each value that holds a secret is moved to an environment variable and replaced by a reference to it.
 */
export function registryCredentials(
  registries: readonly Record<string, unknown>[],
  secrets: Readonly<Record<string, string>>,
): { credentials: Record<string, unknown>[]; environment: Record<string, string> } {
  const environment: Record<string, string> = {};
  const credentials = registries.map((registry, index) => {
    const credential: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(registry)) {
      if (typeof value !== "string") {
        credential[key] = value;
        continue;
      }
      // Every string goes through the environment, because the CLI expands a "$" found in any of them.
      const name = `DEPENDABOT_REGISTRY_${index}_${key.replaceAll(/\W/g, "_").toUpperCase()}`;
      environment[name] = value.replaceAll(
        /\$\{\{\s*secrets\.(\w+)\s*\}\}/g,
        (_, secret: string) => {
          const found = secrets[secret];
          if (found === undefined)
            throw new Error(`The registry secret ${secret} was not passed in`);
          return found;
        },
      );
      credential[key] = `$${name}`;
    }
    return withHost(credential, registry);
  });
  return { credentials, environment };
}

/** `dependabot.yml` calls a type `npm-registry` and Dependabot's proxy `npm_registry`; for git it is `git` and `git_source`, which is looked up by host. */
function withHost(
  credential: Record<string, unknown>,
  registry: Record<string, unknown>,
): Record<string, unknown> {
  const type = String(registry.type).replaceAll("-", "_");
  if (type !== "git") return { ...credential, type };
  if (typeof registry.url !== "string") throw new Error("A git registry needs a url");
  return { ...credential, type: "git_source", host: new URL(registry.url).host };
}
