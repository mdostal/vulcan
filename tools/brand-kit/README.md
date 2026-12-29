# Brand kit

Logo candidates from three image models, and thirty judges who score alone, argue and vote. The owner decides. It runs the hive's own logo code (`/plugin-hive:logo-exploration`) when the skill's image tool is not available. [PROMPT.md](PROMPT.md) is the prompt for the whole job.

You need Node 20, the `plugin-hive` plugin, and a folder for the run with a `brief.json`:

```json
{
  "name": "Product",
  "about": "What it does and for whom, in plain words. The judges read this.",
  "brief": "Name, tone and colours. The image models read this.",
  "directions": [{ "name": "Short name", "direction": "One idea, described as a flat picture." }]
}
```

Every key goes in as the environment variable `K`, never as an argument.

| Step                  | Command                                                                                            |
| --------------------- | -------------------------------------------------------------------------------------------------- |
| Make candidates       | `K=… node generate.mjs --run=<folder> --with=gemini --variants=8` (also `gateway` and `xai`)       |
| Cut them out          | `PLAYWRIGHT=<package.json> node prepare.mjs --run=<folder>`, then open `contact-sheet.html`        |
| Sheets for the judges | `PLAYWRIGHT=… PERSONAS=<file> node judge.mjs --run=<folder> --sheets --pick=1g0a,2o3b,…` (5 to 20) |
| Score, argue, vote    | `K=… PERSONAS=<file> node judge.mjs --run=<folder> --score`, then `--argue`                        |
| Result                | `PERSONAS=<file> node judge.mjs --run=<folder> --tally` writes `panel.json` and `panel.md`         |
| Change a chosen one   | `K=<Gemini key> node generate.mjs --run=<folder> --with=gemini --edit=<id> --ask="…"`              |

- Keys in Portunus: `dostal-shared-gemini` for `gemini`, `vercel-ai-gateway-key` for `gateway` and for the judges, `xai-api` for `xai`. Its exec tool stops after 30 seconds, so start the long steps in the background from a small script that takes the key and exports it as `K`.
- `PLAYWRIGHT` is a `package.json` of a project that has Playwright. `PERSONAS` is `personas-30.md` from the `ariadne-ui-overhaul` skill.
- The models often draw four logos in one picture. `prepare.mjs` cuts them apart (`1g0a` to `1g0d`); look at the contact sheet, and use `--whole` if it cut a logo in two.
- `--score` and `--argue` only ask the judges whose answer is missing, so run them again after an error. For a new pick, remove the folder `panel` first.

## Tokens

`node tokens.mjs` makes `.pHive/brand/tokens.json` from `brand-system.yaml`, then `web/src/tokens.css` and `docs/stylesheets/tokens.css` from the tokens. Run it after every change to the brand or to `motion.yaml`. `node tokens.mjs --check` changes nothing; `scripts/verify` runs it and fails if a file differs, a pair in `contrast` falls below its limit or is written with a ratio that does not measure true, a role lacks a light or dark value, or a movement lacks its trigger, duration, meaning or less-motion fallback.
