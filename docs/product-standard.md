# Product standard

Every product Vulcan provisions or maintains is held to five rules (vulcan#71, PANT-3799; rule 5 vulcan#135, PANT-4426):

1. **Full UI.** It has a UI for everything it holds and does: every entity it stores can be seen and edited there, and every action it takes can be started or watched there.
2. **Runs alone.** It runs on its own, with its own local store, for somebody who has no Pantheon.
3. **Download.** It ends as an app ordinary people can download (desktop and/or mobile).
4. **Links optional.** Links to other products go through adapters and are optional: the product still works when none of them is there.
5. **Connections.** It has a Connections screen in its settings. It finds the other apps on the same computer through the list of running apps, and connects to one only after that app's owner says yes, for only what was agreed. The contract is [Connections](connections.md); the shared piece is `lib/connections.mjs`.

Libraries and one-off tools can be exempt, but only with a written reason.

**Download** means more than a file to download: [Installed means installed](installed.md)
says what an installed product does (a real app that stays, no fixed port, updates itself,
finds the others, keeps its data apart, says what it is), and it is checked by evidence (a
release with packages and a dated [install test](install-test.md) record), not by what the
profile declares. `vulcan installed` reports it.

## Local names, no fixed ports

Every product also follows [Local names](local-names.md) (vulcan#134, PANT-4428). It listens on
loopback at a port the system picks, never on a default such as `3000`. It opens as
`http://<name>.localhost` through the shared front door, writes its entry in the per-user list
of running apps, and accepts only its own `Host`. It still works fully at its direct address
when the front door is not running.

## Docs, licence and self-update

The owner's answer to Q4 (2026-12-29, epic `vulcan-repo-checkup`) adds two more things every
repo is checked for. They apply to libraries and tools too; an exemption never covers them.

- **Docs.** A `README.md` and a `docs/` folder.
- **Licence.** A `LICENSE` file that matches the `licence` settings layer once the owner has
  answered it. While the layer is `not_chosen`, the check-up shows an open row and asks for a
  choice; it reports no finding.
- **Self-update** is **not yet decided** (Q4). Its plan, [Safe self-update](plans/self-update.md),
  still has D1-D3 open, so a check-up reads it as `unknown` for a product and `not_needed` for an
  exempt library or tool, never `missing`.

[`vulcan checkup`](checkup.md) reads these the way that page says. If the owner answers Q4
differently later, this section follows the answer.

## Declaring it

A repo declares where it stands in `.pHive/project-profile.yaml`. `vulcan provision` scaffolds the block (every item `unknown`) when it writes the profile, and `vulcan kickoff` fills it in:

```yaml
kind: product # product | library | tool
product_standard:
  ui: web + desktop shell, every entity has a list and a detail screen
  runs_alone: SQLite in the app data dir, no Pantheon calls needed
  download: 'planned: PANT-1234'
  links_optional: flayr and mnemosyne through adapters, both optional
  connections: 'planned: PANT-1235'
  exempt_reason: ''
```

Each item is read as:

| Value                                                            | Read as    |
| ---------------------------------------------------------------- | ---------- |
| a description, or `true`                                         | met        |
| a string starting with `planned` (`"planned: PANT-123"`, quoted) | planned    |
| `no`, `false`, `none`                                            | not met    |
| missing, empty, `unknown`                                        | undeclared |

The scaffold also carries an `installed:` block with the seven points of [Installed](installed.md), each `unknown`; that block is a declaration only, and `vulcan installed` checks it against evidence.

A repo with `kind: library` or `kind: tool` **and** a non-empty `exempt_reason` is exempt. A library or tool without a reason is not exempt: its items are read like a product's and the report says the reason is missing. A repo with no `kind` is a product.

## What `vulcan maintain` reports

[`vulcan maintain`](commands/maintain.md) reads the profile on `dev` (on the default branch while `dev` is missing) and prints one line per repo:

```
product standard (product): UI yes (web + desktop shell, ...); runs alone yes (...); download planned (planned: PANT-1234); links optional yes (...); connections planned (planned: PANT-1235)
product standard: exempt (library: shared parser, no end users)
product standard (product): UI undeclared; runs alone undeclared; download undeclared; links optional undeclared; connections undeclared [.pHive/project-profile.yaml missing]
```

`--json` carries the same as `productStandard`: `{ kind, exempt, reason?, items: [{ key, label, status, detail? }], meets, problem?, profile }`, where `profile` is `present`, `missing`, `unparsable` or `probe failed`. The standard is reported, not drift: it never changes `ok` or the exit code, and `--fix` does nothing about it. Meeting it is product work, done in the product's own tickets.

## A new product without a UI gets a planning ticket

When `vulcan provision` sets up a new product (a repo it creates, or one that gets its profile scaffolded now), it adds the `plan-product-ui` step unless the profile already declares the UI (met or planned) or exempts the repo. That step files one Multica ticket, `[plan] <owner/repo>: plan the full UI before any code is generated`, in the repo's Multica project when it has one. The ticket states the standard and asks for:

- every entity and action, with the screen that shows or does it;
- the local store it runs on without Pantheon;
- the download target;
- the links to other products, as optional adapters;
- the Connections screen ([Connections](connections.md));
- `product_standard` set in the profile (`ui: "planned: <ticket>"`, quoted, until it is built), or `kind: library` / `kind: tool` with an `exempt_reason`;
- build tickets for the UI, filed from the plan.

No product code is generated for it: the plan comes first. The step runs once per repo (it is recorded in the meta manifest), and re-reads the profile before filing, so a profile that declares the UI by then files nothing.
