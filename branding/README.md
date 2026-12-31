# Vulcan Brand

Vulcan's brand identity — colors, states, typography, personality, and logo directions — built for
the product's own name mythology (Vulcan, the Roman god of the forge, the Hephaestus
equivalent: fire, molten metal, the anvil, and precision tooling that turns raw material
into something built to spec).

- **Colors:** Temper Steel `#3E6690` leads (the bar, links, where you are), Anvil Charcoal
  `#3A3532` is text and strictness, Forge Ember `#C1440E` is the one thing to do on a
  screen, Ash Parchment `#FAF7F2` is what lies on the page and Cold Ash `#E6E4E0` is the
  page. Orange Heat `#F47B36` is ember for the logo on dark. Every role has a light and a
  dark value, with measured contrast.
- **States:** Required, Preferred, Allowed, Off, Not chosen, and a repo that differs with or
  without a reason each have a word and a shape, never only a color.
- **Typography:** Space Grotesk (display) / IBM Plex Sans (body) / IBM Plex Mono (repo
  names, paths, commands).
- **Logo:** the **maker**: Vulcan holding up the inside of his own helmet, picked by the owner
  on 2026-12-28. The **furnace**, a brick furnace with one eye and its door open, is the
  second icon; whoever uses Vulcan can choose it in the settings. Every file and the rules
  for using them: [`.pHive/brand/logo/USAGE.md`](../.pHive/brand/logo/USAGE.md).

The brand was refreshed on 2026-12-28. The end of the guide lists what changed and why. The
docs site and the desktop app icon use the maker and take their colours from the tokens.

- **Tokens:** `.pHive/brand/tokens.json` is made from `brand-system.yaml`, and
  `web/src/tokens.css` and `docs/stylesheets/tokens.css` from it, by
  `node tools/brand-kit/tokens.mjs`. `scripts/verify` fails if they differ or a pair falls
  below 4.5 to 1 (text) or 3 to 1 (outlines).
- **Motion:** `.pHive/brand/motion.yaml`: every movement with its trigger, duration, what it
  means, and what happens when the system asks for less motion.

Open [`brand-guide.html`](./brand-guide.html) for the full guide: palette, every role in light
and dark, contrast, states, type, spacing, and the settings screen as an example. The other
September logo concepts are in this file's git history.

## What's here vs. what's live

This folder is a curated, human-facing copy for browsing the repo. The files Vulcan
actually scans and synthesizes decisions from live at `.pHive/brand/` (same two files) —
that's Hive's own state directory, not meant for casual browsing. If the brand system
changes (a new logo, a palette tweak), update `.pHive/brand/` first since that's what
drives the in-app decision flow, then re-copy the finalized files here.

| File | Purpose |
|---|---|
| `brand-guide.html` | Full visual brand guide — open directly in a browser. |
| `brand-system.yaml` | Structured tokens (colors, light and dark roles, contrast, states, type, spacing, radius, personality, concept directions). |

This mirrors sibling Pantheon god Consus's own `branding/` convention (see
`consus/branding/README.md`), so the split reads the same way across the ecosystem: one
canonical machine-facing source under `.pHive/`, one human-facing browsing copy here.
