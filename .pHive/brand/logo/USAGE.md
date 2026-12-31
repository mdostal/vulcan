# The Vulcan logo

There are two icons, and one of them is the logo.

- **The maker** is the logo: Vulcan at his work, holding up the inside of his own helmet. It is used wherever Vulcan shows itself.
- **The furnace** is the other icon: a brick furnace with one eye and its door open, the Cyclops who worked his fire. Whoever uses Vulcan can choose it in the settings. It is never used in the docs, on the website or in shared links.

The owner picked both on 2026-12-28 (6g5c and 3o3b in `../logo-explorations/20261229T040800Z/selected.yaml`). Never redraw, smooth, straighten or simplify a shape. `source/maker.json` and `source/furnace.json` are the masters; `build.mjs` makes every other file from them.

## Which file

Each icon has the same files, in `maker/` and `furnace/`.

| For | File |
| --- | --- |
| A light page | `color/logo-color.svg` |
| A dark page | `color/logo-color-dark.svg` |
| The steel bar, a photo or any other busy ground | `favicon/app-icon.svg`, the icon on its ash tile |
| One colour, light page or print | `mono/logo-black.svg` |
| One colour, dark page | `mono/logo-white.svg` |
| Browser tab | `favicon/favicon.svg` (follows light and dark), `favicon/favicon.ico` |
| App and phone icon | `favicon/app-icon.svg`, `app-icon-1024.png`, `apple-touch-icon-180.png` |
| Profile picture, shared links, header | `social/` |

`src-tauri/icons/` holds the icons of the desktop app. They are made from the maker: `npx tauri icon .pHive/brand/logo/maker/favicon/app-icon-1024.png -o <folder>`, then copy the files that are already there.

## Colours

| Part | Light | Maker, dark | Furnace, dark |
| --- | --- | --- | --- |
| Iron: helmet, bricks | `#3a3532` | `#ece8e2` | `#7b736b` |
| Steel: shaded side, door | `#3e6690` | `#6f9bc8` | `#6f9bc8` |
| Ember: apron, fire | `#c1440e` | `#d9541a` | `#d9541a` |
| Heat: skin, flame | `#f47b36` | `#ff9a63` | `#ff9a63` |
| Ash: joints, eyelid | `#e6e4e0` | not used | `#ece8e2` |

Only the colours change between light and dark, never the shapes. The brighter dark values are for the logo only, not for text or buttons.

## Rules

- **Air:** keep free space around it of at least a tenth of its height.
- **Size:** at least 24 px high on a screen and 10 mm in print. Only the browser tab goes smaller.
- **The name** beside it is Space Grotesk Bold.
- Never put the coloured logo straight on the steel bar: its own steel disappears there. Use the tile.
- One icon at a time. Never show both beside each other, except where you choose between them.
- Do not recolour a part, mirror it, add an outline, a shadow, a glow or a gradient, or tilt it.
