---
'kera-terminal': minor
---

The dashboard now has a Public URL switch. Turning it on (after a confirmation) starts the Cloudflare tunnel for a running `kera listen`, even from a standalone `kera ui` when exactly one `kera listen` is running; a warning bar stays up with a Turn off button while it is on. The first-run screen gains a Turn on public URL button. Starting and stopping go through the same authenticated control channel as `kera stop`, with a per-action proof. `kera restart` still restarts with the launch flags only, so a tunnel turned on from the dashboard is not carried over.
