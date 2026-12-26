# dependabot-anywhere

Runs [Dependabot](https://github.com/dependabot/dependabot-core) updates as pull requests from any GitHub Actions runner, x64 or ARM.

GitHub's own Dependabot needs an x64 runner, and the images its command-line tool uses are published for x64 only. This repository builds those images for arm64 from Dependabot's own source and turns each update into a pull request.
