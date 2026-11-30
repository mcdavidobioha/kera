# Publishing Kera from GitHub Actions

Kera is packaged for the public npm registry. Contributors and the release workflow use the pnpm
version pinned in `package.json`. End users can run `npx @kera/mcp`, `pnpx @kera/mcp`, or
`bunx @kera/mcp` after publication.

## One-time setup

1. Claim the `@kera` scope on npm and confirm the publishing account can publish `@kera/mcp`.
2. Enable **Allow GitHub Actions to create and approve pull requests** in the repository's Actions
   settings so Changesets can open version PRs.
3. Configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for this repository
   and `release.yml`. If publishing with a token instead, use an npm granular access token with the
   required publish permissions and bypass 2FA enabled. Save it as the GitHub Actions secret `NPM_TOKEN`.

The release workflow runs on a GitHub-hosted runner with `id-token: write`. It sets
`NPM_CONFIG_PROVENANCE=true`. For npm provenance, the `repository.url` in `package.json` must match
the public GitHub repository running the workflow.

## Cut a release

Obtain explicit project-owner approval before publishing to npm or creating a public GitHub
release. A normal push to `main` can trigger publication of an unpublished version. Milestone
pushes before approval use `[skip ci]` after running the quality gates locally.

1. Run `pnpm install` and `pnpm run check` locally. Use `pnpm test` to run only the tests.
2. Run `pnpm changeset` for a publishable change. Include the generated file in the pull request.
3. After the change merges to `main`, review and merge the version PR opened by Changesets.
4. The release workflow installs with `pnpm install --frozen-lockfile`, runs `pnpm run check`, and
   invokes `pnpm changeset publish`. Changesets uses `pnpm publish` for unpublished versions and the
   action creates the corresponding GitHub release.

To inspect the package contents locally, run `pnpm run build` followed by `pnpm pack --dry-run`.
See the [development guide](DEVELOPMENT.md) for the tarball smoke test.
