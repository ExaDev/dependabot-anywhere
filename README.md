# dependabot-anywhere

[![CI](https://img.shields.io/github/actions/workflow/status/ExaDev/dependabot-anywhere/ci.yml?branch=main&label=CI)](https://github.com/ExaDev/dependabot-anywhere/actions/workflows/ci.yml) [![Images](https://img.shields.io/github/actions/workflow/status/ExaDev/dependabot-anywhere/images.yml?branch=main&label=images)](https://github.com/ExaDev/dependabot-anywhere/actions/workflows/images.yml)

Runs [Dependabot](https://github.com/dependabot/dependabot-core) updates as pull requests from any GitHub Actions runner, x64 or ARM.

GitHub's own Dependabot needs an x64 runner, and the images that its command-line tool uses are published for x64 only. This repository builds those images for arm64 from Dependabot's own source, and provides a reusable workflow that turns each update into a pull request. It reads the `.github/dependabot.yml` you already have.

If GitHub's own Dependabot works for you, use that. This is for repositories whose jobs have to run on ARM machines, or that want Dependabot's updates to run on a schedule and a runner of their own.

## Use it

1. Create a [GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) with write access to contents and pull requests, and to workflows if you update `github-actions`. Install it on the repository. It needs no webhook.
2. Create an [environment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) that only your default branch can use, and store the App's private key in it as `DEPENDABOT_ANYWHERE_PRIVATE_KEY`. A repository secret works too, but then anyone who can push a branch can read the key.
3. Add this workflow, with your App's client ID:

```yaml
name: Dependabot anywhere

on:
  schedule:
    - cron: "0 5 * * *"
  workflow_dispatch:

permissions: {}

jobs:
  update:
    permissions:
      actions: read
      contents: read
      pull-requests: read
      vulnerability-alerts: read
    uses: ExaDev/dependabot-anywhere/.github/workflows/update.yml@v1
    with:
      client-id: YOUR_CLIENT_ID
      environment: dependabot-anywhere
      runs-on: ubuntu-24.04-arm
    secrets:
      DEPENDABOT_ANYWHERE_PRIVATE_KEY: ${{ secrets.DEPENDABOT_ANYWHERE_PRIVATE_KEY }}
```

`v1` moves with each release; pin a commit instead if you want to choose when to move.

GitHub's own Dependabot reads `.github/dependabot.yml` too. When it, or anyone else with a branch in the repository, already has a pull request open that makes exactly the same change, this workflow leaves that one alone and opens none. Set `duplicates` to `replace` to keep this workflow's pull request instead and close the one from GitHub's Dependabot.

Two pull requests count as the same only if they leave the same files with the same contents, so one that groups updates differently still appears beside these. To stop GitHub's Dependabot proposing version updates at all, move the configuration to a name it does not look for, such as `.github/dependabot-anywhere.yml`, and give that name in `config-file`. Its security updates have their own switch in the repository's settings.

### Inputs

| Input              | Default                     | Meaning                                                                                                                   |
| ------------------ | --------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `client-id`        |                             | Client ID of the GitHub App that opens the pull requests. Required.                                                       |
| `runs-on`          | `ubuntu-latest`             | Runner for the job that runs Dependabot: a label, or a JSON array of labels. It needs Docker and the GitHub CLI.          |
| `control-runs-on`  | `ubuntu-latest`             | Runner for the `plan` and `publish` jobs, in the same form. See [self-hosted runners](#self-hosted-runners).              |
| `environment`      |                             | Environment that holds the App's private key.                                                                             |
| `config-file`      | `.github/dependabot.yml`    | Path of the configuration on the default branch. The format is always that of `dependabot.yml`.                           |
| `branch-prefix`    | `dependabot-anywhere`       | First part of every branch name. It also marks which pull requests a run looks after, so two callers need different ones. |
| `security-updates` | `true`                      | Whether to fix the repository's open Dependabot alerts.                                                                   |
| `follow-schedule`  | only when run on a schedule | Whether version updates wait for the day `dependabot.yml` gives them. Set `true` or `false` to choose.                    |
| `duplicates`       | `skip`                      | What to do when another open pull request makes exactly the same change: `skip` or `replace`, described above.            |
| `job-timeout`      | `45m`                       | Longest time one Dependabot job may take.                                                                                 |

If `dependabot.yml` names private registries, pass their secrets as a JSON object in the `registry-secrets` secret, under the names the file uses:

```yaml
secrets:
  DEPENDABOT_ANYWHERE_PRIVATE_KEY: ${{ secrets.DEPENDABOT_ANYWHERE_PRIVATE_KEY }}
  registry-secrets: '{"NPM_TOKEN": ${{ toJSON(secrets.NPM_TOKEN) }}}'
```

## What it does

- **Version updates** for every entry in `dependabot.yml` that is due. A schedule's day counts and its time does not, so run the workflow once a day.
- **Security updates** for open Dependabot alerts that have a fixed version, whether or not `dependabot.yml` covers them.
- **Refreshes** of the pull requests it opened. It updates one when its base branch has changed the same files, replaces it when a newer version comes out, and closes it when the update is no longer needed.

It never pushes to a pull request that someone else has committed to, and never proposes an update again after a person has closed it.

It follows the options in [GitHub's reference](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference), with these differences:

- `multi-ecosystem-groups` is refused.
- In `pull-request-branch-name`, `separator` and `max-length` work, and the other settings have no effect. The `branch-prefix` input sets the prefix.
- `@dependabot` commands in comments do nothing.
- Any other option it does not act on gives a warning in the run.

## Security

Updating a dependency can run code from the package. The workflow is split so that such code never meets a credential that can write:

| Job       | Runs package code | Holds                                                                                                                      |
| --------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `plan`    | no                | A read-only token.                                                                                                         |
| `update`  | yes               | A read-only token and any registry secrets. Dependabot's proxy adds them to requests, so the package code never sees them. |
| `publish` | no                | A token for this one repository, made from the App's key.                                                                  |

The `update` job hands over a list of proposed changes, and `publish` treats it as hostile. It rejects any file outside the directories the job was planned for, any workflow change that does not come from `github-actions`, and any attempt to touch a pull request other than the one being refreshed. Every branch it writes is under the prefix.

On arm64, both images are resolved to a digest, and the run stops unless GitHub's [build attestation](https://docs.github.com/en/actions/concepts/security/artifact-attestations) shows that this repository's image workflow built exactly that content on `main`. On x64, the Dependabot CLI makes the same kind of check on upstream's own images.

On a public repository, anyone can read the run's log, which names the vulnerable dependencies it is updating.

The jobs of one run share their artifacts. Package code runs inside Dependabot's container and cannot reach them, but code that broke out of the container onto the runner could forge another entry's list of changes. `publish` would still hold it to what that entry may change.

Do not call the workflow from a `pull_request` or `pull_request_target` trigger.

### Self-hosted runners

The jobs need different things, because only `update` runs package code:

| Job                  | Input             | Needs                                                                               | Isolation                                                                             |
| -------------------- | ----------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `update`             | `runs-on`         | Linux on x64 or arm64, with Docker, the GitHub CLI, `jq` and `curl`                 | Its own throwaway virtual machine, with its network limits set outside that machine   |
| `plan` and `publish` | `control-runs-on` | Any runner with Git and Bash that can reach GitHub, nodejs.org and the npm registry | A clean runner for each job. A container or a pod is enough, and Docker is not needed |

Every job installs Node.js, which needs the `libatomic` library. GitHub's own `actions-runner` image does not have it, so add it to yours: on Debian and Ubuntu the package is `libatomic1`.

Dependabot starts containers and changes network rules, so an `update` job can get past limits set on the machine or pod it runs in. That is why it needs a whole machine of its own.

**Never run `publish` on a machine that an `update` job, or any job from a pull request, has used.** It holds the App's private key, and code left behind by the other job could read it. Both inputs may name the same runners only if each job gets a new machine that is destroyed afterwards. GitHub's hosted runners already work this way.

## Images

The images are at `ghcr.io/exadev/dependabot-anywhere/proxy` and `ghcr.io/exadev/dependabot-anywhere/updater-<ecosystem>`, for arm64 only, and need no login. [`upstream.json`](upstream.json) says which Dependabot releases they come from. To check one yourself:

```sh
gh attestation verify oci://ghcr.io/exadev/dependabot-anywhere/updater-npm:latest --repo ExaDev/dependabot-anywhere
```

A few of the tools that Dependabot installs come as x64 downloads by default. [`patches/`](patches) selects an arm64 build of each. Elm is the exception: the version Dependabot needs exists only for x64, so that one program runs under QEMU.

An image is published only after three checks: it reports arm64, every x64 binary in it is on [a short list of files that nothing runs natively](tools/foreign-binaries.txt), and it completes a real update that proposes a pull request.

## Development

You need Node.js 26 and pnpm. `pnpm check` runs the type checker, the linter, the formatter and the tests. The tests of the real attestation check run only when `GH_TOKEN` is set.

- `src/steps/` holds the three jobs, and the rest of `src/` the logic they share.
- `tools/` builds, checks and publishes the images.
- `smoke/` says which real update each image has to complete.

This repository [updates its own dependencies](.github/workflows/dependencies.yml) with the released workflow, on an arm64 runner.

A daily workflow opens a pull request when Dependabot releases a new version. Its checks build every image from that version, and fail if a patch no longer applies or if Dependabot has added an ecosystem.

Each change to `main` is released automatically, but only once every image that it needs is published. Until then `v1` stays on the version before.

[dependabot-anywhere-fixture](https://github.com/ExaDev/dependabot-anywhere-fixture) runs the whole workflow on both architectures against dependencies that are outdated on purpose.

## Licence

[MIT](LICENSE). The images contain other projects' work: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). This project is not affiliated with GitHub or Dependabot.
