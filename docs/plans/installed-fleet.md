# Installed: where the fleet stands (PANT-4427, #136)

- **Checked:** 2026-12-30, with `vulcan installed --gods-yaml <pantheon-v2 dev pantheon.gods.yaml> --table`.
- **Repos:** the 38 entries of `pantheon.gods.yaml` on pantheon-v2 `dev`.
- **Totals (points):** proven 0, declared 0, missing 266, exempt 0, unknown 0.

Each repo is checked against the seven points in [Installed](../installed.md). A point is **proven** only by a release with Linux and macOS packages and a dated install-test record on a clean system; see [Install Test](../install-test.md). No repo has an install-test record yet, so no point is proven anywhere. No repo has an `installed:` block in its profile yet, so nothing is declared and nothing is exempt.

## Table

| Repo                          | real app | stays   | no fixed port | updates itself | finds others | data separate | says what it is |
| ----------------------------- | -------- | ------- | ------------- | -------------- | ------------ | ------------- | --------------- |
| mdostal/pantheon-v2           | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/ops-checker           | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/consus                | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/heimdall              | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/auriga                | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/minerva               | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/argus                 | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/portunus              | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/janus                 | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/vesta                 | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/hellsing              | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/vulcan                | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/mnemosyne             | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/rolodex               | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/echo                  | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/anonymizer            | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/votum                 | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/fama                  | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/proteus               | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/cardea                | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/private-repo               | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/sosia                 | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| firefly-events/flayr          | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| firefly-events/private-repo         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| firefly-events/private-repo   | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/kids-learning-app     | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/private-repo           | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| firefly-events/plugin-hive    | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/oss-audit             | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/ariadne               | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/private-repo           | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/private-repo          | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/dostal-tools          | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/private-repo | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/gigradar              | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/private-repo            | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/vanguard              | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/private-repo       | missing  | missing | missing       | missing        | missing      | missing       | missing         |

## What was read per repo

The branch is the repo's working branch as resolved by Vulcan. "Profile" is `.pHive/project-profile.yaml` on that branch.

| Repo                          | Branch read   | Profile    | Release and packages                            |
| ----------------------------- | ------------- | ---------- | ----------------------------------------------- |
| mdostal/pantheon-v2           | `dev`         | present    | no release                                      |
| mdostal/ops-checker           | `dev`         | missing    | no release                                      |
| mdostal/consus                | `dev`         | present    | release v0.17.2 has no package for linux, macos |
| mdostal/heimdall              | `dev`         | present    | release v0.36.1 has no package for linux, macos |
| mdostal/auriga                | `dev`         | present    | release v0.3.0 has no package for linux, macos  |
| mdostal/minerva               | `dev`         | present    | release v0.3.0 has no package for linux, macos  |
| mdostal/argus                 | `dev`         | missing    | no release                                      |
| mdostal/portunus              | `dev`         | present    | release v0.34.0 has no package for linux, macos |
| mdostal/janus                 | `dev`         | present    | release v0.3.0 has no package for linux, macos  |
| mdostal/vesta                 | `dev`         | present    | no release                                      |
| mdostal/hellsing              | `dev`         | missing    | no release                                      |
| mdostal/vulcan                | `dev`         | present    | release v0.5.0 has no package for linux, macos  |
| mdostal/mnemosyne             | `dev`         | present    | release v0.16.0 has no package for linux, macos |
| mdostal/rolodex               | `dev`         | present    | release has Linux and macOS packages            |
| mdostal/echo                  | `dev`         | missing    | no release                                      |
| mdostal/anonymizer            | `dev`         | missing    | no release                                      |
| mdostal/votum                 | `dev`         | present    | no release                                      |
| mdostal/fama                  | `dev`         | present    | no release                                      |
| mdostal/proteus               | `dev`         | missing    | no release                                      |
| mdostal/cardea                | `dev`         | present    | release v0.1.0 has no package for linux, macos  |
| mdostal/private-repo               | `dev`         | present    | release v0.5.1 has no package for linux, macos  |
| mdostal/sosia                 | `dev`         | present    | no release                                      |
| firefly-events/flayr          | `development` | missing    | no release                                      |
| firefly-events/private-repo         | `development` | missing    | no release                                      |
| firefly-events/private-repo   | `dev`         | missing    | no release                                      |
| mdostal/kids-learning-app     | `dev`         | present    | no release                                      |
| mdostal/private-repo           | `dev`         | present    | no release                                      |
| firefly-events/plugin-hive    | `develop`     | present    | release v2.16.0 has no package for linux, macos |
| mdostal/oss-audit             | `dev`         | missing    | no release                                      |
| mdostal/ariadne               | `dev`         | present    | release v0.3.1 has no package for linux, macos  |
| mdostal/private-repo           | `dev`         | missing    | no release                                      |
| mdostal/private-repo          | `master`      | missing    | no release                                      |
| mdostal/dostal-tools          | `main`        | missing    | no release                                      |
| mdostal/private-repo | `main`        | missing    | no release                                      |
| mdostal/gigradar              | `dev`         | unparsable | release v0.59.0 has no package for linux        |
| mdostal/private-repo            | `main`        | present    | no release                                      |
| mdostal/vanguard              | `dev`         | missing    | no release                                      |
| mdostal/private-repo       | `dev`         | present    | no release                                      |

## Notes

- **Closest to proven:** `mdostal/rolodex`. Its latest release `v0.5.0` has an AppImage, a `.deb`, a macOS `.dmg`, a Windows installer and `latest*.yml` update feeds. It lacks only the install test and the profile block. It is the natural first product to run the full install test on Linux and macOS.
- **`mdostal/gigradar`:** release `v0.59.0` has macOS packages (`.dmg`, `.app.tar.gz`) but no Linux package. Its profile does not parse (a YAML error near line 87), so its product-standard answers cannot be read either.
- **`mdostal/vanguard`:** listed in `pantheon.gods.yaml`, but GitHub does not resolve the repo (`Could not resolve to a Repository`). It shows as "missing" only because every read returned 404. The registry entry needs fixing or the repo needs creating.
- **No profile at all:** ops-checker, argus, hellsing, echo, anonymizer, proteus, flayr, private-repo, private-repo, oss-audit, private-repo, private-repo, dostal-tools, private-repo, vanguard. With no profile the kind defaults to `product`, so none of them can be exempt until they declare a kind and a reason.
- **Possible exemptions (assumption, not checked):** plugin-hive, dostal-tools, private-repo, private-repo, oss-audit, ops-checker and pantheon-v2 look like libraries, tools or platform code rather than apps. Each needs `kind: library` or `kind: tool` and an `exempt_reason` in its profile before any gap issue is filed against it.

## Gap issues

`vulcan installed --issues-dry` lists one issue per repo with a gap, titled `Install gaps: <what is missing>`. They have **not** been filed yet: 37 issues across the fleet (vanguard cannot take one) are an outward-facing mass action, and several repos above probably need an exemption first. Filing waits for the operator's go-ahead, then runs as `vulcan installed --gods-yaml <file> --file-issues`. It skips repos that already have an open `Install gaps:` issue and refuses any repo it could not read.
