# Development & Release Guide

This guide covers local development workflows, quality gates, npm package preparation, and automated publishing for **Kera** (`kera-mcp` on npm).

---

## 1. Prerequisites

- **Node.js:** 22 recommended; CI also tests Node 20.
- **Package manager:** pnpm 10, pinned to an exact version in `package.json`. If pnpm is unavailable and Corepack is installed, run `corepack enable pnpm`.
- **Git:** `>= 2.40.0`
- **C++ build toolchain:** Required only if `better-sqlite3` needs to compile a native binary for your OS/Node ABI.

Verify your environment before starting:

```bash
node -v
pnpm --version
```

---

## 2. Local Setup & Scripts

Clone the repository and install dependencies:

```bash
git clone https://github.com/mcdavidobioha/kera.git
cd kera
pnpm install
```

Commit `pnpm-lock.yaml` with dependency changes. CI and release jobs use `pnpm install --frozen-lockfile`.
If you switch Node.js major versions and see a SQLite native module version mismatch, run
`pnpm rebuild better-sqlite3` with the Node.js version you intend to use.

### Standard pnpm Scripts

| Command                 | Purpose                                                                   |
| ----------------------- | ------------------------------------------------------------------------- |
| `pnpm run build`        | Bundles both adapters into their package-local `dist/` directories        |
| `pnpm run dev`          | Runs Kera directly in TypeScript during development                       |
| `pnpm run typecheck`    | Runs strict TypeScript type checking                                      |
| `pnpm run lint`         | Enforces code style, strict typing, and `no-console` (`stdout` isolation) |
| `pnpm run format`       | Formats source and documentation files                                    |
| `pnpm run format:check` | Verifies formatting without mutating files                                |
| `pnpm test`             | Executes unit and integration test suites                                 |
| `pnpm run check`        | Runs lint, formatting, typecheck, tests, and build                        |

### Run Kera from a Source Checkout

Build the workspace before connecting an MCP client to local source:

```bash
pnpm install --frozen-lockfile
pnpm run build
```

The dedicated MCP executable is `packages/mcp/dist/index.js`. Replace
`/absolute/path/to/kera` with your checkout path in the MCP client configuration:

```json
{
  "mcpServers": {
    "kera": {
      "command": "node",
      "args": [
        "/absolute/path/to/kera/packages/mcp/dist/index.js",
        "--target",
        "http://127.0.0.1:3000"
      ]
    }
  }
}
```

The umbrella CLI provides the same MCP server locally through
`kera mcp --target http://127.0.0.1:3000` after you build the workspace and alias the CLI:

```bash
alias kera="node \"$PWD/packages/cli/dist/index.js\""
kera mcp --target http://127.0.0.1:3000
```

Use production setup from [MCP client setup](MCP_SETUP.md) instead unless you are actively
changing Kera itself.

---

## 3. Milestone & Engineering Workflow

Kera is developed in vertical slices defined in `docs/DESIGN.md` (Milestones 0–6):

1. Read `AGENTS.md` and `docs/DESIGN.md` before introducing new modules.
2. Keep core business logic in `packages/core/`, decoupled from the CLI and MCP adapters.
3. Never write logs, banners, or debug output to `stdout`—use `console.error` (`stderr`) exclusively so MCP stdio framing remains intact.
4. Run `pnpm run check` before opening a pull request.

---

## 4. Preparing for npm Publishing

### Step 1: Verify npm Access

Kera publishes as `kera-mcp` under the `mcdavidobioha` npm account. Before the first
release, confirm `npm whoami` reports that account. See [GitHub publishing](GITHUB_PUBLISHING.md)
for first-release approval and Trusted Publishing setup.

### Step 2: Inspect the Package Tarball

The `files` allowlists in the public packages include `dist`, `README.md`, and `LICENSE`.
The MCP package also ships the skills and `server.json`. Tests, local databases, and source-only
configuration stay out of the archives.

Run a dry-run tarball inspection:

```bash
pnpm run check
pnpm -C packages/mcp pack --dry-run
pnpm -C packages/cli pack --dry-run
```

Verify that:

- Both packages include `dist/index.js` with a `#!/usr/bin/env node` shebang and distinct
  executable names (`kera` in `kera-terminal` and `kera-mcp` in `kera-mcp`).
- The packed CLI lists `kera-mcp` as a runtime dependency with a registry version.
- The MCP package includes `dist/index.d.ts` without dependencies on the private workspace.
- `skills/webhook-debugging/SKILL.md`, `README.md`, and `LICENSE` are included.
- `server.json` is included and its server and npm package versions match `package.json`.
- No `.env`, `*.db`, `tests/`, or `src/` files appear in the archive list.

### Step 3: Clean-Environment `npx` Smoke Test

Test the packed tarball in an isolated temporary directory before releasing:

```bash
smoke_dir=$(mktemp -d)
pnpm -C packages/mcp pack --out "$smoke_dir/kera-mcp.tgz"
cd "$smoke_dir"
mkdir "$smoke_dir/home"
env -i PATH="$PATH" HOME="$smoke_dir/home" npm_config_cache="$smoke_dir/npm-cache" \
  npx -y --package ./kera-mcp.tgz -- \
  kera-mcp --target http://127.0.0.1:3000 --port 4400 --data-dir "$smoke_dir/data"
```

Choose a free listen port. Send the following as a single line over stdin and check for a
JSON-RPC result with `serverInfo.name: "kera"` and `serverInfo.version` matching `package.json`
on stdout. Startup diagnostics belong on stderr. Close stdin after receiving the result.
The upstream need not be running for the handshake.

```text
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"kera-smoke","version":"1.0.0"}}}
```

After owner-approved publication, end users can launch the package with `npx -y kera-mcp`
or install the umbrella `kera-terminal` package and run `kera mcp`.

---

## 5. Versioning & Release Workflow

Kera uses **Semantic Versioning (`SemVer`)** and [Changesets](https://github.com/changesets/changesets) for changelog generation and releases.

### Adding a Changeset in a PR

When a pull request introduces a user-facing feature, fix, or breaking change:

```bash
pnpm changeset
```

Select the bump level (`patch`, `minor`, or `major`), write a concise summary, and commit the generated Markdown file inside `.changeset/`.

### Automated GitHub Actions Release Flow

The release workflow opens or updates a version PR when changesets reach `main`. After that PR
merges, it runs `pnpm run check` and `pnpm changeset publish`, which uses `pnpm publish` to publish
to the npm registry with provenance via Trusted Publishing. See
[GitHub publishing](GITHUB_PUBLISHING.md) for initial publication and trusted publisher setup.

### Manual Emergency Publish

For an authorized manual release from a clean working tree on `main`:

```bash
pnpm install --frozen-lockfile
pnpm run check
pnpm publish --access public
```

Use the GitHub Actions release workflow when provenance is required.
