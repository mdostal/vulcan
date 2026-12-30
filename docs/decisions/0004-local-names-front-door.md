# ADR 0004: Local names use a small front door Vulcan builds, not a wrapped proxy (PANT-4425)

- **Status:** **Proposed**. The owner accepts or changes it on the PR
- **Date:** 2026-12-30
- **Decided by:** not yet decided. vulcan#134 asks Vulcan to "first decide between building
  it small and wrapping an existing proxy"; this is the proposal
- **Recorded by:** pantheon-build-hive (PANT-4425)

## Context

vulcan#134 (PANT-4425) asks that no product hold a fixed port, that each app open at
`http://<app>.localhost`, and that one small front door per user pass requests on by name,
reading a per-user list of running apps. The rules are in [Local names](../local-names.md).

What the front door has to do:

- look up the name on every request in a folder of small JSON files that apps write and
  remove themselves, and ignore entries whose process is gone;
- pass requests on with the original Host, as streams, with WebSocket upgrades;
- refuse a foreign Host, another user of the computer and other devices;
- start with the first app that needs it, one per user, on port 80 when allowed and a shared
  port otherwise, and leave a port another program holds alone;
- ship inside the installed apps (product standard rule 3: something ordinary people
  download).

## Options

|                                 | Build it small (Node, no dependencies)                                           | Wrap Caddy                                                                                         | Wrap Traefik                                                                   |
| ------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Reads the list                  | directly, on every request                                                       | needs a writer that turns the list into Caddy config and pushes it to the admin API                | file provider can watch a folder, but in its own format, so still a translator |
| Liveness (dead process, health) | built in                                                                         | translator's job                                                                                   | translator's job                                                               |
| Other users of the computer     | checked per connection (Linux `/proc/net/tcp`, macOS `lsof`)                     | not available; its admin API is itself a loopback port any user can reach unless moved to a socket | not available                                                                  |
| Size to ship                    | ~850 lines with comments (registry, front door, app helper, command); needs Node | a separate Go binary per platform (size not checked)                                               | a separate Go binary per platform (size not checked)                           |
| Moving parts                    | one process                                                                      | two (Caddy + translator)                                                                           | two                                                                            |
| HTTPS, HTTP/2, caching          | no (not needed: `.localhost` is a secure context without a certificate)          | yes                                                                                                | yes                                                                            |

## Decision

**Build it small**, in `lib/local-names/` (registry, front door, app helper) with the
`local-names` command (`bin/local-names.mjs`). Zero dependencies, so a product can import it
or copy it.

Reasons: the hard parts are the list, liveness and the same-user check, which a wrapped proxy
does not do; we would write a translator anyway and also ship a second binary per platform. What a full proxy
adds (TLS, HTTP/2, caching) is not needed on loopback.

The contract is the file format in [Local names](../local-names.md#3-the-list-of-running-apps),
not the code. A product in another language writes the same file and runs the same Host check.

## Consequences

- The front door needs a Node runtime. A product that runs on Node can start it itself.
  Sosia, the first adopter, is TypeScript (GitHub's language count); that it runs on Node at
  install is **not verified yet**. A single-file build (Node SEA) for products without Node
  is follow-up work.
- The same-user check is done for Linux and macOS. Windows has none yet; the doc says so.
- If we later need TLS or HTTP/2 on loopback, wrapping Caddy behind the same list stays
  possible: the list and the Host rules do not change.
