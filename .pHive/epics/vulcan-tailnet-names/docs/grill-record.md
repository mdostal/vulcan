# Grill record: vulcan-tailnet-names (PANT-4789)

Pressure-tested before building, 2026-12-31. A score of 80 or more means the plan had to change.
Facts marked *(tried)* were run here with the official Tailscale 1.106.6 client on a private test
tailnet (Headscale 0.29.9, two people, three devices). It has no certificates, so HTTPS itself was
not tried there; that is tn-06.

## G1. Services, serve, or a device per app (score 85, decided: a device per app)

See ADR 0005. **Decision:** one tailnet device per app, PANT-4544's method.

## G2. A userspace `tailscaled` opens every local port (score 100, plan changed)

PANT-4544 runs `tailscaled --tun=userspace-networking` per app, and this plan was going to reuse it.
*(tried)* With only port 80 served, another person's device also opened two unrelated programs that
listened on 127.0.0.1 of that computer, by their own port numbers at the device's address. The client's source
says the same: a port it does not serve is passed on to 127.0.0.1. `--shields-up` stops that, and
stops the served port too *(tried)*. An access rule could narrow it, but then safety depends on a
rule in somebody's admin console.
**Decision:** keep the method, one device per app, but build the device on Tailscale's own library
(`tsnet`), which refuses every port it was not told to answer. Sosia's node has this hole today;
tn-04 replaces it and the ticket says so.

## G3. How the device reaches the front door (score 80, plan changed)

A loopback port can be reached by a browser and by other users. `tailscale serve` can use a Unix
socket, but only root may set one *(tried: "must be root to serve a path or Unix socket")*.
**Decision:** our helper connects to a Unix socket in the front door's private folder. No new port.

## G4. The network lets in more people than the owner means (score 95, plan changed)

*(tried)* Another person on the same tailnet reached the served app. Being on the tailnet is not
permission.
**Decision:** the front door answers only the person the device belongs to, plus logins the person
adds. No login, a tagged device or a Funnel mark is refused. A device signed in with a tag has no
person, so nobody gets in until a login is added.

## G5. The app cannot tell the front door from another program (score 90, plan changed)

Another user of the computer can connect to the app's port and write `Tailscale-User-Login: owner`.
**Decision:** the front door adds a proof made with a random key in a 0600 file in the private folder
(first the key itself, since the security review a signature; see below). The
app accepts the tailnet name, and believes who is asking, only with it, and drops those headers
otherwise. The front door drops them from `.localhost` requests as well.

## G6. An app that never thought about this (score 90, plan changed)

An app that relies on "only this computer can reach me" must not appear on a network because
somebody switched on "all".
**Decision:** the app opts in with `tailnet: "own-sign-in"` or `"identity"` in its entry. Without
it the switch does nothing for that app, and status says why.

## G7. "Once" against one sign-in per device (score 70, decided)

Every new device must be signed in. **Decision:** a sign-in link per app by default. Who wants it to be
really once names a file with their own reusable auth key; we store the path, never the key.

## G8. The certificate log (score 75, decided)

HTTPS names are published in public certificate logs. The name and the tailnet's name become known,
not the app. **Decision:** say so before the first turn-on. The device name is the app's name only.

## G9. What the check can honestly claim (score 80, plan changed)

A check on the same computer cannot see the internet from outside. **Decision:** it checks what
would make the name reachable (a public DNS address, the app's port open on a network address), and
sends the refusals for real through the front door. What it could not do is "not checked", never a pass.

## G10. Windows (score 40, decided)

The front door has no same-user check on Windows, so tailnet names stay off there and status says so.

## Security boundaries

| Who | Must not | Stopped by |
| --- | --- | --- |
| The internet | reach an app | no Funnel code in the helper; Funnel mark refused; public DNS check |
| Another person on the tailnet | use an app | login check in the front door |
| Anyone on the tailnet | reach other programs of the computer | tsnet refuses other ports |
| Another user of the computer | pretend to be the front door or a person | 0700 folder, signed proof, the port's owner is checked first (Linux, macOS) |
| A web page in the owner's browser | flip a switch | exact Host and Origin |
| Another site's page in an allowed person's browser | act in an app as that person | own Origin required for WebSockets and for anything but GET, HEAD, OPTIONS |
| Another program of the same user | - | not stopped: it can already read the app's files |

## What the security review changed

An agent that did not write the code reviewed `f1a34e5` and blocked it on four points. All were fixed
in `e898bec`, each with a test in `test/local-names-tailnet.test.mjs`.

| Finding | Score | Now |
| --- | --- | --- |
| TN-1 One slow app stalls the check, and the off switch, of every app | 90 | total time limits; checks run beside the main loop; a check that hangs closes that name |
| TN-2 A person taken off the list keeps an open WebSocket | 88 | one reader of the settings ends the connections of whoever is no longer allowed |
| TN-3 The proof was the key itself, reusable by whoever saw it once | 85 | a signature for one app, one person and 60 seconds; new key per front door |
| TN-4 Any web page could act as an allowed person | 82 | own Origin required |
| TN-5 to TN-11 | 75-25 | fixed as well |

The same reviewer then said "merge" and named three smaller points (TN-8 rest, TN-12, TN-13), fixed after it:
the command says when any change does not reach the front door; forms of pages that send no referrer
work; an off and on during a check starts over instead of raising a false alarm.
