# Frontend2 — "Ink & Gold"

Minimal, luxury redesign of the whole SignalDesk frontend. Colour choices and rationale: see `DESIGN.md`.

## What's inside
Files keep their original paths, so they drop straight over the project:

| File | Change |
|---|---|
| `index.html` | Fonts (Cormorant Garamond, Inter, IBM Plex Mono) + theme colour |
| `src/index.css` | New colour tokens, fonts, tabular numbers |
| `src/components/ui/{button,card,badge,tabs}.tsx` | Sharp, hairline, underline-tab styling |
| `src/pages/Landing.tsx`, `landing.css` | New landing page |
| `src/pages/Auth.tsx`, `NotFound.tsx` | Redesigned sign-in and 404 |
| `src/pages/Dashboard.tsx` | New header wordmark; status colours use theme tokens |
| `previews/` | Screenshots of landing, sign-in, 404 and mobile |

## Apply
From the project root:

    cp -r frontend2/index.html frontend2/DESIGN.md .
    cp -r frontend2/src/. src/

Then `bun run dev`. Only visual files changed; no engine, backend or data code was touched.
