# Kera Brand Assets (`assets/`)

Centralized brand assets for the [Kera repository](https://github.com/mcdavidobioha/kera), the `kera-mcp` and `kera-terminal` npm packages, and the local dashboard.

## Directory Structure

```text
assets/
├── logos/
│   ├── kera-icon-dark.svg              # Transparent Swiss K-antenna mark (dark backgrounds)
│   ├── kera-icon-light.svg             # Transparent Swiss K-antenna mark (light backgrounds)
│   ├── kera-logo-dark.svg              # Transparent mark + wordmark (dark backgrounds)
│   ├── kera-logo-light.svg             # Transparent mark + wordmark (light backgrounds)
│   └── kera-icon-transparent-*.png     # Transparent raster icons (512, 128, 64, 32 px)
├── badges/
│   ├── kera-header.svg                 # kera-mcp package header
│   ├── kera-cli-header.svg             # kera-terminal package header
│   └── kera-dashboard-header.svg       # Dashboard package header
├── social/
│   └── social-preview.png              # 1280x640 GitHub OpenGraph repository preview
└── demo.gif                            # Dashboard demo (failed webhook, inspect, replay, theme), shown in the README
```

## How Monorepo Packages Share Images (GitHub + npm)

When you expand into `packages/mcp`, `packages/cli`, and `packages/dashboard`:

1. **Keep one single source of truth** in the root `assets/` folder—never duplicate images across packages.
2. **Use `raw.githubusercontent.com` URLs in each package's `README.md`** so headers render on **both GitHub and npmjs.com** (relative paths like `../../assets/...` break on npmjs.com because npm only packs files inside each package folder):

```markdown
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/mcdavidobioha/kera/main/assets/badges/kera-header.svg">
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/mcdavidobioha/kera/main/assets/logos/kera-logo-light.svg">
    <img alt="Kera" src="https://raw.githubusercontent.com/mcdavidobioha/kera/main/assets/badges/kera-header.svg" height="64">
  </picture>
</p>
```

3. **For the Dashboard web UI (`packages/dashboard`)**, import `../../assets/logos/kera-icon-dark.svg` directly via your bundler (Vite/tsup) so it compiles into the static bundle.
