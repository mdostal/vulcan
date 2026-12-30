# Installed across the fleet (PANT-4427, #136)

On 2026-12-30, `vulcan installed --gods-yaml <registry> --issues-dry --json` checked the active host and gods in [Pantheon's registry](https://github.com/mdostal/pantheon-v2/blob/92753de04ec098a309c95272c50a694e8bd9736c/pantheon.gods.yaml) plus the Multica workspace repositories. The combined list contains 39 distinct repositories.

0 proven, 0 declared, 252 missing, 7 exempt, 14 unknown across 273 points. A missing point means the [evidence](../installed.md) is missing. The feature may exist.

## Table

| Repo                          | Branch      | real app | stays   | no fixed port | updates itself | finds others | data separate | says what it is |
| ----------------------------- | ----------- | -------- | ------- | ------------- | -------------- | ------------ | ------------- | --------------- |
| mdostal/pantheon-v2           | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/ops-checker           | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/consus                | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/heimdall              | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/auriga                | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/minerva               | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/argus                 | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/portunus              | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/janus                 | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/vesta                 | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/hellsing              | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/vulcan                | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/mnemosyne             | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/rolodex               | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/echo                  | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/anonymizer            | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/votum                 | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/fama                  | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/proteus               | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/cardea                | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/private-repo               | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/sosia                 | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/updater               | dev         | exempt   | exempt  | exempt        | exempt         | exempt       | exempt        | exempt          |
| firefly-events/flayr          | development | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| firefly-events/private-repo         | development | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| firefly-events/private-repo   | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/kids-learning-app     | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/private-repo           | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| firefly-events/plugin-hive    | develop     | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/oss-audit             | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/ariadne               | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/private-repo           | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/private-repo          | master      | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/dostal-tools          | main        | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/private-repo | main        | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/gigradar              | dev         | unknown  | unknown | unknown       | unknown        | unknown      | unknown       | unknown         |
| mdostal/private-repo            | main        | missing  | missing | missing       | missing        | missing      | missing       | missing         |
| mdostal/vanguard              | dev         | unknown  | unknown | unknown       | unknown        | unknown      | unknown       | unknown         |
| mdostal/private-repo       | dev         | missing  | missing | missing       | missing        | missing      | missing       | missing         |

## Evidence by repository

| Repo                          | Profile      | Release packages and clean tests                                                 |
| ----------------------------- | ------------ | -------------------------------------------------------------------------------- |
| mdostal/pantheon-v2           | present      | no release; no install test on linux, macos                                      |
| mdostal/ops-checker           | missing      | no release; no install test on linux, macos                                      |
| mdostal/consus                | present      | release v0.17.2 has no package for linux, macos; no install test on linux, macos |
| mdostal/heimdall              | present      | release v0.36.1 has no package for linux, macos; no install test on linux, macos |
| mdostal/auriga                | present      | release v0.3.0 has no package for linux, macos; no install test on linux, macos  |
| mdostal/minerva               | present      | release v0.3.0 has no package for linux, macos; no install test on linux, macos  |
| mdostal/argus                 | missing      | no release; no install test on linux, macos                                      |
| mdostal/portunus              | present      | release v0.34.0 has no package for linux, macos; no install test on linux, macos |
| mdostal/janus                 | present      | release v0.3.0 has no package for linux, macos; no install test on linux, macos  |
| mdostal/vesta                 | present      | no release; no install test on linux, macos                                      |
| mdostal/hellsing              | missing      | no release; no install test on linux, macos                                      |
| mdostal/vulcan                | present      | release v0.5.0 has no package for linux, macos; no install test on linux, macos  |
| mdostal/mnemosyne             | present      | release v0.16.0 has no package for linux, macos; no install test on linux, macos |
| mdostal/rolodex               | present      | Linux and macOS packages available, no install test on linux, macos              |
| mdostal/echo                  | missing      | no release; no install test on linux, macos                                      |
| mdostal/anonymizer            | missing      | no release; no install test on linux, macos                                      |
| mdostal/votum                 | present      | no release; no install test on linux, macos                                      |
| mdostal/fama                  | present      | no release; no install test on linux, macos                                      |
| mdostal/proteus               | missing      | no release; no install test on linux, macos                                      |
| mdostal/cardea                | present      | release v0.1.0 has no package for linux, macos; no install test on linux, macos  |
| mdostal/private-repo               | present      | release v0.6.0 has no package for linux, macos; no install test on linux, macos  |
| mdostal/sosia                 | present      | no release; no install test on linux, macos                                      |
| mdostal/updater               | present      | Embedded library with no standalone UI                                           |
| firefly-events/flayr          | missing      | no release; no install test on linux, macos                                      |
| firefly-events/private-repo         | missing      | no release; no install test on linux, macos                                      |
| firefly-events/private-repo   | missing      | no release; no install test on linux, macos                                      |
| mdostal/kids-learning-app     | present      | no release; no install test on linux, macos                                      |
| mdostal/private-repo           | present      | no release; no install test on linux, macos                                      |
| firefly-events/plugin-hive    | present      | release v2.16.0 has no package for linux, macos; no install test on linux, macos |
| mdostal/oss-audit             | missing      | no release; no install test on linux, macos                                      |
| mdostal/ariadne               | present      | release v0.3.1 has no package for linux, macos; no install test on linux, macos  |
| mdostal/private-repo           | missing      | no release; no install test on linux, macos                                      |
| mdostal/private-repo          | missing      | no release; no install test on linux, macos                                      |
| mdostal/dostal-tools          | missing      | no release; no install test on linux, macos                                      |
| mdostal/private-repo | missing      | no release; no install test on linux, macos                                      |
| mdostal/gigradar              | unparsable   | profile not read: unparsable                                                     |
| mdostal/private-repo            | present      | no release; no install test on linux, macos                                      |
| mdostal/vanguard              | probe failed | cannot verify working branch                                                     |
| mdostal/private-repo       | present      | no release; no install test on linux, macos                                      |

## Gap issues and install tests

The dry run proposed 36 issues and created none. PANT-4452 tracks operator approval and the remaining exemption decisions. The check skipped three repositories.

- `mdostal/updater` declares a library exemption with a reason in its profile.
- `mdostal/gigradar` has an unreadable profile. Repair the profile and rerun the check before filing.
- `mdostal/vanguard` came from the workspace list. GitHub returned 404 for the repository. Confirm access or correct the workspace URL before filing.

[Rolodex v0.5.0](https://github.com/mdostal/rolodex/releases/tag/v0.5.0) has Linux and macOS packages. [v0.4.0](https://github.com/mdostal/rolodex/releases/tag/v0.4.0) only offers a tarball. Step 9 of the [install test](../install-test.md) still needs two consecutive desktop releases with a working upgrade path.
