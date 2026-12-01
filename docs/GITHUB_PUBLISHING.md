# Publishing Kera from GitHub Actions

Kera is packaged for the public npm registry. Contributors and the release workflow use the pnpm
version pinned in `package.json`. End users can run `npx -y kera-mcp` after publication.

## One-time setup

1. Confirm the `mcdavidobioha` npm account can publish `kera-mcp`.
2. Enable **Allow GitHub Actions to create and approve pull requests** in the repository's Actions
   settings so Changesets can open version PRs.
3. npm requires an existing package before you can configure a trusted publisher. For a new
   package, obtain explicit owner approval and publish the first version manually with 2FA from
   a clean checkout of the approved, versioned release commit. Run `pnpm install --frozen-lockfile`
   and `pnpm run check`, then `npm publish --access public` while signed in as the authorized
   publisher. This step publishes the package publicly.
4. In the package's **Settings → Trusted publishing** on npm, add a GitHub Actions trusted
   publisher. Set **Organization or user** to `mcdavidobioha`, **Repository** to `kera`, and
   **Workflow filename** to `release.yml`. Leave **Environment name** blank and enable
   **Allow npm publish**. npm requires the first successful OIDC publish within two days of
   creating the configuration, so set it up when the next release is ready. The same relationship
   can be registered from the CLI once the package exists:

   ```bash
   npm trust github kera-mcp --file release.yml --repo mcdavidobioha/kera --allow-publish
   ```

   `kera-mcp` already has this trusted publisher configured for `release.yml`.

The release workflow runs on a GitHub-hosted Node.js 24 runner with `id-token: write`. pnpm 10
delegates publication to the bundled npm CLI, which authenticates using
[Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) without a repository npm token.
npm generates provenance for the public package from this public repository. The
`repository.url` in `package.json` must match the GitHub repository running the workflow.

## Cut a release

Obtain explicit project-owner approval before publishing to npm or creating a public GitHub
release. Merging a pull request into `main` can trigger publication of an unpublished version.
Keep any pull request that would trigger publication open until the owner approves the release.

1. Run `pnpm install` and `pnpm run check` locally. Use `pnpm test` to run only the tests.
2. Run `pnpm changeset` for a publishable change. Include the generated file in the pull request.
3. After the change merges to `main`, review the version PR opened by Changesets. Update both
   `version` and `packages[0].version` in the root `server.json` to match `packages/mcp/package.json`
   before merging the version PR.
4. The release workflow installs with `pnpm install --frozen-lockfile`, runs `pnpm run check`, and
   invokes `pnpm changeset publish`. Changesets uses `pnpm publish` for unpublished versions and the
   action creates the corresponding GitHub release.

To inspect package contents locally, run `pnpm run build`, then `pnpm -C packages/mcp pack --dry-run`
and `pnpm -C packages/cli pack --dry-run`.
See the [development guide](DEVELOPMENT.md) for the tarball smoke test.

## Publish to the official MCP Registry

The [registry manifest](../server.json) advertises Kera as a local `stdio` server. Its name,
`io.github.mcdavidobioha/kera`, must match the `mcpName` field shipped in `package.json`. Use the
checkout of an approved release after npm serves that exact version with the ownership field.
The existing `kera-mcp@0.2.0` npm release predates this field and cannot be used for registration.

With project-owner approval and the [publisher CLI](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/quickstart.mdx#step-3-install-mcp-publisher)
installed, run from the repository root:

```bash
mcp-publisher validate
mcp-publisher login github
mcp-publisher publish
```

For [Glama](https://glama.ai/mcp/servers), use **Add Server** with the GitHub repository and complete
the GitHub ownership claim. `glama.json` lists the authorized maintainer. `smithery.yaml` is a
legacy stdio manifest; Smithery no longer offers the corresponding self-service install flow.
