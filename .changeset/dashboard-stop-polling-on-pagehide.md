---
'kera-mcp': patch
'kera-terminal': patch
---

The dashboard stops its public-URL status polling when the page is closed, so a late or failed poll no longer tries to redraw a page that is gone.
