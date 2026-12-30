# Installed means installed

The [product standard](product-standard.md) says a product runs alone and ends as a download.
This page says what "installed" means, and how Vulcan checks it by evidence instead of by what
a profile declares (vulcan#136, PANT-4427).

## The seven points

A product is installed when:

1. **It is a real app.** A package for Linux and macOS, then Windows, with everything it needs
   inside. An icon in the app menu and its own window. No terminal and no toolchain.
2. **It stays.** It can start at login and keep running in the background if the person wants
   that. Opening it twice brings the first window forward.
3. **It holds no fixed port** and has a local name (vulcan#134).
4. **It updates itself** (vulcan#64). Updates come from its own releases, so what is merged
   and released reaches installed copies.
5. **It finds the other products** (vulcan#135).
6. **Its data is separate** from the program. Update and uninstall leave it the same, byte for
   byte.
7. **It says what it is:** installed version, newest version and last update result, in its
   settings.

Libraries and one-off tools are exempt, with the same written reason the product standard asks
for (`kind: library` or `kind: tool` with `product_standard.exempt_reason`).

## Proof, not declarations

A point is **proven** only by evidence:

- **a release with packages.** The latest GitHub release carries a package for Linux
  (`.AppImage`, `.deb`, `.rpm`, flatpak or snap) and for macOS (`.dmg`, `.pkg`,
  `.app.tar.gz`). Point 1 needs this;
- **a dated install-test record per platform.** `.pHive/install-tests/*.yaml` on the working
  branch holds one record per [install test](install-test.md). For each of Linux and macOS,
  the newest valid record must pass the steps that prove the point.

| Point           | Install-test steps that prove it            |
| --------------- | ------------------------------------------- |
| real app        | `install`, `first_start` (and the packages) |
| stays           | `login_start`, `single_instance`            |
| no fixed port   | `no_fixed_port`, `local_name`               |
| updates itself  | `update` (with a `from_version`)            |
| finds others    | `finds_others`                              |
| data separate   | `update`, `uninstall`, `data_unchanged`     |
| says what it is | `version_shown`                             |

Windows records are read but not required yet.

## What each point reads as

| Status     | Means                                                                                  |
| ---------- | -------------------------------------------------------------------------------------- |
| `proven`   | the release and both platforms' newest records prove it                                |
| `declared` | "declared, not checked": the profile says it is met, but no record proves it           |
| `missing`  | no proof, and the profile does not say it is met (undeclared, `no`, or `planned: ...`) |
| `exempt`   | a library or tool with a written reason                                                |
| `unknown`  | a GitHub read failed (rate limit, 403, timeout), or the profile could not be read      |

A profile may declare where it stands in an `installed:` block, read the same way as
`product_standard` (a description or `true` is met, `planned: ...` is planned, `no` is not met):

```yaml
installed:
  real_app: Tauri bundle, AppImage + dmg
  stays: tray icon, autostart plugin, single-instance plugin
  no_fixed_port: 'planned: PANT-1234'
  updates_itself: tauri updater against our own releases
  finds_others: unknown
  data_separate: app data dir, never the install dir
  says_what_it_is: Settings > About
```

A declaration never makes a point proven. It moves it from `missing` to `declared`, so the table
shows what is claimed and what is checked apart.

## `vulcan installed`

```
vulcan installed [<owner/repo> ...] [--repos a/b,c/d] [--json | --table]
```

Report-only: it makes GET calls to GitHub and writes nothing. With no repos named it reads the
fleet (the same list as `vulcan baseline`). `--table` prints one markdown row per repo;
`--json` gives `{ rows: [{ slug, ref, installed }], counts }`, where each `installed` is
`{ kind, exempt, reason?, points: [{ key, label, status, detail }], proven, profile, badRecords? }`.

A record that is not valid evidence (no date, a platform Vulcan does not know, `clean_system`
not `true`, no version) is listed under `badRecords` and not counted.

`--issues-dry` lists the gap issue each product would get; `--file-issues` files them on GitHub,
one per repo, and skips a repo that already has an open issue titled `Installed means installed: ...`.
A repo with an `unknown` point is not filed (check again first). The issue (`installedGapIssue`) names
each point that is `missing` or only `declared`, and nothing for `unknown` (that is checked
again) or `exempt`.
