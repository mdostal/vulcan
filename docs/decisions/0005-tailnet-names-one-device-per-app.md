# ADR 0005: Each app gets its own tailnet device, built on Tailscale's library (PANT-4789)

- **Status:** **Proposed**. Accepted when the PR is merged
- **Date:** 2026-12-31
- **Recorded by:** pantheon-build-claude-api-2 (PANT-4789)

## Context

Every app on the [local names](../local-names.md) list should also open at its own private HTTPS
name for the devices of the person's tailnet: turned on once, never public, without giving up that
apps listen on loopback only.

## Options

|                           | Tailscale Services                                                              | `serve` on the computer's own name | A `tailscaled` per app      | **A `tsnet` device per app** |
| ------------------------- | ------------------------------------------------------------------------------- | ---------------------------------- | --------------------------- | ---------------------------- |
| A name per app            | yes                                                                             | no: ports or paths of one name     | yes                         | yes                          |
| Host cookies kept apart   | yes                                                                             | no: cookies ignore ports           | yes                         | yes                          |
| A person's own laptop     | no: the host must be a tagged device                                            | yes                                | yes                         | yes                          |
| Set-up per app            | an admin defines each Service; each host needs approval unless a rule grants it | none                               | one sign-in                 | one sign-in                  |
| Same app on two computers | two hosts of one Service, treated as the same thing                             | two names                          | two names                   | two names                    |
| Other local ports         | closed                                                                          | not changed by this                | **open to the tailnet**     | closed                       |
| Reaches the front door by | a port                                                                          | a port; a socket needs root        | a port; a socket needs root | a private socket             |
| Needs                     | the client, 1.86 or later                                                       | the client                         | the client's `tailscaled`   | our helper, compiled with Go |

The open ports in the third column decided it. In userspace mode `tailscaled` passes a connection
to any port it does not serve on to 127.0.0.1. We tried it with 1.106.6: another person's device
opened unrelated programs on the computer. `--shields-up` closes those ports and the served one.
`tsnet` answers only ports it was told to; anything else is refused.

## Decision

One small helper process per app (`tools/local-names/tailnet-node`), started and stopped by the
front door. It asks the tailnet who is calling and passes the request to the front door's private
socket. The front door decides who gets in and signs that for the app, for one app, one person and one
minute. The app decides what they may do.

## Consequences

- The computer's own Tailscale is neither needed nor changed.
- The helper has to be compiled (`scripts/build-tailnet-node`, needs Go) until a release ships it.
  Without it nothing starts and nothing complains.
- The names share one tailnet domain, so an app could still set a cookie for all of them. Cookies are
  not what keeps the apps apart; the front door's checks are.
- Each app is one more device in the tailnet and one more small process.
- We follow Tailscale's library releases for security fixes.
- Services stay a good choice for a server with a tagged device and several hosts. Nothing here
  stops that; it would be a second way to start a name, behind the same front door rules.

Sources: Tailscale's pages on [Services](https://tailscale.com/kb/1552/tailscale-services),
[serve](https://tailscale.com/kb/1242/tailscale-serve) and
[tsnet](https://tailscale.com/docs/features/tsnet), and the client's source at v1.106.6
(`wgengine/netstack/netstack.go`, `tsnet/tsnet.go`).
