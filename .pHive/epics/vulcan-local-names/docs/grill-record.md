# Grill record: vulcan-local-names (PANT-4428, mdostal/vulcan#134)

The plan was pressure-tested before building, on 2026-12-30. The issue says: where the plan needs a
choice, take the issue's proposal, write it down and go on. Ask the owner only about money,
making something public, or something that cannot be undone. None of the points below is one of
those, so each one is decided here. A score of 80 or more means the plan had to change.

## G0. Two tickets for one issue (score 90, plan changed)

PANT-4425 (filed 14:09 UTC, assigned to pantheon-build-hive) and PANT-4428 (filed 14:19 UTC,
assigned to vulcan-build, with the HOW) both carry #134. PANT-4425 already had three WIP commits
on `pant-4425-local-names` (`lib/local-names/registry.mjs`, `front-door.mjs`, `app.mjs`).
**Decision:** PANT-4428 is the epic, because it is newer and carries the owner's HOW. PANT-4425 is
not rebuilt. It becomes story **ln-02** (the shared piece) and continues on its own branch. Filing
a second ln-02 ticket would have two agents writing the same files.

## G1. Build it small, or wrap an existing proxy (score 85, decided: build small)

Candidates: Caddy, Traefik, nginx, or a small Node front door.
- An external proxy is one more binary to ship, update and sign in every product's installer, on
  every platform. None of them reads our per-user list natively, so we would still write a
  generator or a plugin and reload on every app start or stop.
- The same-user check (G4) needs to see the peer socket's owner. No stock proxy does that.
- What we need is small: Host lookup, stream pass-through, WebSocket pipe, three refusals.
  `front-door.mjs` on the ln-02 branch does it in about 300 lines with no dependencies.

**Decision:** build it small, in Node, with no dependencies, in `lib/local-names/`. Revisit only if
TLS or HTTP/2 becomes a requirement. Neither is: `.localhost` is a secure context without a
certificate.

## G2. Two lists on one Linux machine (score 85, contract changed)

`XDG_RUNTIME_DIR` is set in a desktop session but often not under cron, `sudo -u`, or some
launchers. An app started that way would write to `~/.local/state/local-names`, and the front
door would read `/run/user/<uid>/local-names`. The app would be silently missing.
**Decision:** the contract falls back to `/run/user/<uid>` when it exists and belongs to the user,
before the state folder. ln-02 implements and tests it.

## G3. A reused process number keeps a dead name (score 85, contract changed)

After a crash, the system can hand the dead app's pid to another program. A check of "is the pid
alive" then keeps the stale entry forever, and the name stays blocked. That breaks the Done-when
box "after a crash, a stale entry does not break the name".
**Decision:** an entry whose pid is alive is still stale when it is more than 30 s old and its
health check fails twice, one second apart. The front door routes only to entries that pass
health. ln-02 tests it with a fake pid that belongs to an unrelated process.

## G4. Another user of the computer (score 70, kept)

The front door listens on loopback, which every local user can reach. Per-user folders give each
user their own front door on a different port. If user B opens user A's port, A's front door
checks the peer socket's owner: on Linux through `/proc/net/tcp*`, on macOS through `lsof`, which
only lists the caller's own sockets. It refuses with 403. The check runs once per connection, not
per request. The app itself keeps its Host check. **Kept as built.** ln-02 must test it with a
second uid on Linux (CI box: `sudo -u nobody curl`). ln-07 covers macOS.

## G5. DNS rebinding and foreign pages (score 80, kept; it is the reason for the Host rule)

A page at `evil.example` that rebinds to 127.0.0.1 sends `Host: evil.example`. The front door
answers 421, and the app answers 421 too, because the app refuses everything except its own name
and loopback address. A page cannot set `Host: sosia.localhost` from a browser. **Kept;**
contract section 4 makes the app-side check mandatory, so the front door is not the only guard.

## G6. Same-user name squatting (score 40, out of scope)

Any program running as the same user can claim `sosia` first. That program can already read the
user's files, so the user is the trust boundary. Being listed grants nothing (contract section 6).
Connections (#135) carry their own yes.

## G7. Port 80 without a port in the address (score 75, deferred to ln-03 with a proposal)

On Linux, binding 80 needs root or `CAP_NET_BIND_SERVICE`. On macOS 10.14 and later, a normal user
may bind 80 on loopback.
**Proposal (ln-03):** on Linux, the "one yes at install" grants `cap_net_bind_service` to the
packaged front-door executable only, never to `node` itself, which would give it to every
script. Only one user's front door can own port 80. Everyone else keeps the shared port. Without
the yes, the shared port 47080 is used, and the address shows it. Another program on port 80 is
left alone.

## G8. Browser and system name resolution (score 70, not verified yet)

Chrome and Firefox resolve `*.localhost` to loopback themselves. Safari and `curl` on macOS also
do on current versions. **Not verified yet** on the versions we support; ln-07 proves it. The
fallback is already in the contract: an app that cannot open its name shows its direct address.

## G9. Windows (score 30, out of scope)

The Done-when names Linux and macOS. The folder rule names `%LOCALAPPDATA%` so the format is
ready, but nothing is tested on Windows in this epic.

## G10. Vulcan's own server holds a fixed default port (4200) (score 80, story added)

`server/index.mjs:543` defaults to `PORT || 4200`, the kind of default this issue removes. It is
also the second product the Done-when needs next to Sosia. **Story ln-06**: Vulcan adopts the
standard. ADR 0001 freezes `server/` except settings. This change is outside the UI and is
allowed by this epic. ln-06 notes it in ADR 0001's log.
