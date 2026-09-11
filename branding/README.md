# Vulcan Brand

Vulcan's brand identity — colors, typography, personality, and logo concepts — built for
the product's own name mythology (Vulcan, the Roman god of the forge, the Hephaestus
equivalent: fire, molten metal, the anvil, and precision tooling that turns raw material
into something built to spec).

- **Colors:** Forge Ember `#C1440E`, Temper Steel `#3E6690`, Anvil Charcoal `#3A3532`,
  Ash Parchment `#FAF7F2`.
- **Typography:** Space Grotesk (display) / IBM Plex Sans (body).
- **Logo direction:** **Wordmark + Symbol** — a struck-hammer glyph (head + haft) beside
  the "VULCAN" wordmark in Space Grotesk Bold. No openai-image MCP was configured for this
  repo, so all five concepts are rendered as inline SVG rather than image-backed exploration
  — see the notice at the top of the Logo Concepts section in the guide.

Open [`brand-guide.html`](./brand-guide.html) for the full guide (palette with WCAG
contrast indicators, type scale, spacing/radius scales, all five logo concepts with
background-contrast variants, and brand-in-context mockups) — the Wordmark + Symbol card
is marked "Selected — docs site" and is the mark now live on the GitHub Pages site.

## What's here vs. what's live

This folder is a curated, human-facing copy for browsing the repo. The files Vulcan
actually scans and synthesizes decisions from live at `.pHive/brand/` (same two files) —
that's Hive's own state directory, not meant for casual browsing. If the brand system
changes (a new logo pass, a palette tweak), update `.pHive/brand/` first since that's what
drives the in-app decision flow, then re-copy the finalized files here.

| File | Purpose |
|---|---|
| `brand-guide.html` | Full visual brand guide — open directly in a browser. |
| `brand-system.yaml` | Structured tokens (colors, type, spacing, radius, personality, concept directions). |

This mirrors sibling Pantheon god Consus's own `branding/` convention (see
`consus/branding/README.md`), so the split reads the same way across the ecosystem: one
canonical machine-facing source under `.pHive/`, one human-facing browsing copy here.
