# Development & Release Guide

This guide covers local development workflows, quality gates, npm package preparation, and automated publishing for **Kera** (`@kera/mcp`).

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
| `pnpm run build`        | Bundles ESM output and TypeScript declarations into `dist/`               |
| `pnpm run dev`          | Runs Kera directly in TypeScript during development                       |
| `pnpm run typecheck`    | Runs strict TypeScript type checking                                      |
| `pnpm run lint`         | Enforces code style, strict typing, and `no-console` (`stdout` isolation) |
| `pnpm run format`       | Formats source and documentation files                                    |
| `pnpm run format:check` | Verifies formatting without mutating files                                |
| `pnpm test`             | Executes unit and integration test suites                                 |
| `pnpm run check`        | Runs lint, formatting, typecheck, tests, and build                        |

---

## 3. Milestone & Engineering Workflow

Kera is developed in vertical slices defined in `docs/DESIGN.md` (Milestones 0–6):

1. Read `AGENTS.md` and `docs/DESIGN.md` before introducing new modules.
2. Keep core business logic inside `src/core/` completely decoupled from `src/mcp/`.
3. Never write logs, banners, or debug output to `stdout`—use `console.error` (`stderr`) exclusively so MCP stdio framing remains intact.
4. Run `pnpm run check` before opening a pull request.

---

## 4. Preparing for npm Publishing

### Step 1: Claim the npm Scope or Package Name

Before publishing your first version, verify and claim your target package name on [npmjs.com](https://www.npmjs.com/):

1. Create or sign in to your [npm account](https://www.npmjs.com/login).
2. Create the **`kera`** organization on npm (`https://www.npmjs.com/org/create`) to publish `@kera/mcp`.
3. **Fallback rule:** If the `@kera` organization handle is unavailable, update `"name"` in `package.json` (and corresponding references in `README.md` and `docs/MCP_SETUP.md`) to one of the pre-approved fallbacks:

   - `@kera-dev/mcp`
   - `kera-mcp`

### Step 2: Inspect the Package Tarball

Ensure `package.json` contains `"files": ["dist", "skills", "README.md", "LICENSE"]` so tests, local databases, and source-only config files are excluded from the published archive.

Run a dry-run tarball inspection:

```bash
pnpm run check
pnpm pack --dry-run
```

Verify that:

- `dist/index.js` is present and starts with `#!/usr/bin/env node`.
- `dist/index.d.ts` type declarations are included.
- `skills/webhook-debugging/SKILL.md`, `README.md`, and `LICENSE` are included.
- No `.env`, `*.db`, `tests/`, or `src/` files appear in the archive list.

### Step 3: Clean-Environment `npx` Smoke Test

Test the packed tarball in an isolated temporary directory before releasing:

```bash
smoke_dir=$(mktemp -d)
pnpm pack --out "$smoke_dir/kera.tgz"
cd "$smoke_dir"
mkdir "$smoke_dir/home"
env -i PATH="$PATH" HOME="$smoke_dir/home" npm_config_cache="$smoke_dir/npm-cache" \
  npx --yes --package ./kera.tgz -- \
  kera-mcp --target http://127.0.0.1:3000 --port 4400 --data-dir "$smoke_dir/data"
```

Choose a free listen port. Send the following as a single line over stdin and check for a
JSON-RPC result with `serverInfo.name: "kera"` and `serverInfo.version` matching `package.json`
on stdout. Startup diagnostics belong on stderr. Close stdin after receiving the result.
The upstream need not be running for the handshake.

```text
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"kera-smoke","version":"1.0.0"}}}
```

After owner-approved publication, end users can launch the package with `npx @kera/mcp`,
`pnpx @kera/mcp`, or `bunx @kera/mcp`.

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
