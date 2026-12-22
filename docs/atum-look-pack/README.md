# Nobitax Atum Look Pack Submission

`nobitax.submission.json` is the producer file for Nobitax's Atum direct-message
background, chat bubbles, composer, start card, and side panel under
`atum.look-pack/1` (v1.2 optional `panel.chrome` and `panel.page_base`).

The Atum coordinator reviews and publishes this pack through Atum's independent
look-pack publication pipeline; publishing is not coupled to a Nobitax deploy.

## Visual Identity & Contrast

The palette mirrors Nobitax's warm paper, sunflower gold, and navy tokens from
`src/app/globals.css`:

- **Accent:** Nobitax deep navy `#26386B` (light, 10.71:1 on warm paper `#FBF8F0`,
  passing Atum's `>= 3.0:1` `contrast_accent` gate) / sunflower gold `#FFD666`
  (dark, 11.96:1 on deep navy `#141E3C`).
- **Light chat ground:** Warm paper `#FBF8F0` (`tone: "light"`) with `#20232B`
  foreground ink (contrast > 15:1), soft sunflower owner bubble `#FFF3C4`, white
  app bubble `#FFFFFF`, shared `#20232B` bubble ink, and hairline `#E8E2D3`.
- **Dark chat ground:** Deep navy `#141E3C` (`tone: "dark"`) with a subtle
  round-glasses lattice (`opacity: 0.10`).
- **Composer:** White fill `#FFFFFF`, `#20232B` ink, navy `#26386B` primary
  action button with `#FFFFFF` action ink (contrast > 11:1). Sunflower gold is
  reserved for accent highlights rather than white-on-yellow buttons.
- **Start card & side panel:** Navy `#26386B` (`tone: "dark"`) under the tiled
  Nobitax round-glasses lattice `nobitax-glasses-lattice-atum.svg`
  (`fit: "tile"`, `tile_px: 144`, `opacity: 0.14`). `panel.background.dark` is
  `null` so the dark-toned navy serves both appearances.
- **Typography:** `be-vietnam-pro` (UI) and `literata` (display/body).

## Asset Hygiene

- `nobitax-glasses-lattice-atum.svg` sits beside `nobitax.submission.json` as
  expected by Atum's importer.
- The SVG uses only Atum's sanitized vector subset (`svg`, `g`, `circle`,
  `path` with geometric/stroke attributes), zero scripts, zero external links,
  and stays well under 2 KiB raw.

## Operator Dry-Run & Publication

From the Atum platform repository with dependencies installed:

```bash
# 1. Dry run (validates schema, SVG sanitizer, contrast ratios, and digests)
pnpm look-pack import --app nobitax --pack /path/to/notax/docs/atum-look-pack/nobitax.submission.json

# 2. Apply after visual and imagery review approval
pnpm look-pack import --app nobitax --pack /path/to/notax/docs/atum-look-pack/nobitax.submission.json --apply
```

After publication, compare light and dark rendering on both Atum Desktop and
Atum iOS with a canary account before general rollout.
