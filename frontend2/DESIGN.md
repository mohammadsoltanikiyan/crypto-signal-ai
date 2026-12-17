# SignalDesk design — "Ink & Gold"

Minimal, luxury, and built for a calm decision-maker. All colours live as tokens in `src/index.css`;
every page and shared component follows them, so a change there restyles the whole app.

## Colour psychology
| Role | Colour | Why |
|---|---|---|
| Ground | Ink black `#0B0B0C` (warm, not blue-black) | Focus and authority; low glare for long sessions |
| Text | Warm ivory `#F1ECE2` | Softer than pure white, reads as premium, less eye strain |
| Muted text | Stone `#A8A294` | Clear hierarchy without harsh contrast (≈7:1 on ground) |
| Accent | Muted gold `#C2A36B` | Value and quality. One accent only, so attention goes where it matters |
| Pass | Sage green | Calm confirmation; neon green raises arousal and FOMO |
| Warn | Soft amber | Notices without alarm |
| Block | Clay red | Signals "stop" without triggering panic trades |

Deliberately avoided: cold fintech blue, neon green/red candles, gradients and glow.

## Type
Cormorant Garamond for display, Inter for text, IBM Plex Mono for data and labels. Numbers are tabular.

## Rules
Sharp 4px radius, hairline borders, no shadows, uppercase tracked labels, tabs as underlines,
motion limited to soft fades and disabled under `prefers-reduced-motion`.
