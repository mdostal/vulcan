# Local names

Every product Vulcan provisions or maintains follows these rules for how it listens on the
computer it is installed on (vulcan#134, PANT-4425). They are part of the
[product standard](product-standard.md#local-names). The shared code is in
`lib/local-names/`; why it is built and not a wrapped proxy is in
[ADR 0004](decisions/0004-local-names-front-door.md).

## The rules

1. **No fixed port.** An app listens on loopback only (`127.0.0.1`), on a port the system picks
   at each start (port `0`). A fixed port can be a setting, never the default. A taken port is
   never a reason not to start.
2. **A name.** Each app opens at `http://<name>.localhost`. A name is one lowercase DNS label
   (`a-z`, `0-9`, `-`, at most 63 characters). Two installs of the same product get two names
   (`sosia`, `sosia-2`); an install keeps the name it got in its own settings and asks for it
   again at the next start.
3. **One front door per user, optional.** It reads the list of running apps and passes each
   request on by name, including WebSocket upgrades and streamed answers. An app works fully
   without it, at its direct address; a desktop window talks to its own app directly.
4. **The list of running apps.** Each app writes one file when it starts and removes it when it
   stops. Entries whose process is gone are ignored.
5. **Safe by default.** Loopback only; the Host check in every app; an owner-only folder; a
   taken name refused and the person told; and being on the list gives no access to anything.

## The list of running apps

One folder per user, mode `0700`; every file in it `0600`:

| System  | Folder                                                                                |
| ------- | ------------------------------------------------------------------------------------- |
| Linux   | `$XDG_RUNTIME_DIR/local-names` (cleared at logout), else `~/.local/state/local-names` |
| macOS   | `~/Library/Application Support/local-names`                                           |
| Windows | `%LOCALAPPDATA%\local-names`                                                          |
| any     | `LOCAL_NAMES_DIR` overrides it                                                        |

Each app writes `<name>.json`, created exclusively (so two apps cannot both take a name):

```json
{
  "schema": 1,
  "id": "6c1f…",
  "name": "sosia",
  "version": "1.2.0",
  "url": "http://127.0.0.1:55202",
  "pid": 41237,
  "health": "/healthz",
  "connect": "/connect",
  "started_at": "2026-12-30T14:20:00.000Z"
}
```

- `url` must be a loopback `http` address. Anything else is refused when written and ignored
  when read.
- `connect` is where another app asks for a connection (vulcan#135). Being on the list gives
  no access: that request decides.
- No keys, tokens or anything about the owner go in the file.
- **Stale entries.** An entry whose `pid` is gone is ignored by the front door and by
  `list`, and replaced by the next app that claims the name. `local-names list --health` also
  drops entries whose health path does not answer 2xx.
- **A taken name.** A second app claiming a name a live app holds is refused
  (`NameTakenError`). It keeps running at its direct address and tells the person which name
  is taken.
- The front door writes `front-door.state.json` (its process and port) in the same folder.

## The Host check

Every app checks the Host of every request and WebSocket upgrade, and accepts exactly:

- `<its name>.localhost`, with any port or none;
- its own loopback address: `127.0.0.1:<port>`, `localhost:<port>`, `[::1]:<port>`.

Anything else gets `421`. A web page that rebinds its own DNS name to `127.0.0.1` still sends
its own name as Host and is refused. `hostAllowed()` in `lib/local-names/registry.mjs` is the
check; `startLocalApp()` installs it.

## The front door

`local-names front-door` (or `startFrontDoor()`) starts it. There is one per user: a second
start finds the running one and stops.

- **Ports.** It tries port 80 first, then the shared port `47080` (`LOCAL_NAMES_PORT` changes
  it) and the nine after it. A port held by another program, or one that needs an
  administrator, is skipped and left alone. With port 80 the address is
  `http://<name>.localhost`; otherwise `http://<name>.localhost:47080`. On the Mac this was
  built on, port 80 was refused without an administrator and it took 47080.
- **What it refuses.** A Host that is not `<name>.localhost` (`421`), a name no live app holds
  (`404`), a connection from another user of the computer (`403`), and other devices (it listens
  on `127.0.0.1` and `::1` only).
- **Another user of the computer.** Checked once per connection. Linux: the owner of the
  client end in `/proc/net/tcp`. macOS: `lsof` run as us sees only our own user's sockets, so the
  client end shows up only when it is ours. Windows: no check yet.
- **What it passes on.** The original Host, `X-Forwarded-For`, `X-Forwarded-Host` and
  `X-Forwarded-Proto`; bodies and answers as streams; WebSocket upgrades piped both ways.

### Port 80 without a port in the address

The address loses its port when the front door holds port 80. That needs one yes at install:

- **Linux:** `sysctl net.ipv4.ip_unprivileged_port_start=80` (persisted in
  `/etc/sysctl.d/`), asked once by the installer. Not built yet.
- **macOS:** not worked out yet.

Without that yes everything works with the shared port in the address.

## For a Node product

```js
import http from 'node:http';
import { startLocalApp } from './lib/local-names/app.mjs';

const server = http.createServer(handler); // attach request/upgrade handlers first
const app = await startLocalApp(server, { name: 'sosia', version: '1.2.0' });
console.log(`Open ${app.address.url}`); // falls back to app.directUrl without the front door
```

`startLocalApp` listens on `127.0.0.1` at a system-picked port (`port:` sets a fixed one),
picks a free name, installs the Host check, writes the entry and removes it on exit or `stop()`.
After a crash the entry stays, its process is gone, and the next start takes the name over.

A product in another language writes the same file and runs the same Host check.

## Browsers

vulcan#134 says Chrome and Firefox open `*.localhost` without DNS setup and treat it as a
secure context. **Not verified yet** in this work: Chrome, Firefox and Safari on Linux and
macOS. Tested so far: `curl` on macOS opens `http://sosia.localhost:47080/` through the front
door. Where a browser or system does not know the name, the app shows its direct address
(`app.directUrl`) next to the name.

## What is not done yet

- `vulcan provision` scaffolding this for new products, and `vulcan maintain` / the check-up
  (vulcan#93) reporting fixed default port, no name, and not on the list.
- Sosia adopting it.
- The port-80 install step, a Windows same-user check, and a single-file front door for
  products without Node.
- Checks in real browsers on Linux and macOS.
