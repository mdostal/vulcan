# Local names

- **Status:** Contract, version 1. Products build against this page.
- **Ticket:** PANT-4428 / [mdostal/vulcan#134](https://github.com/mdostal/vulcan/issues/134)
- **Epic:** `.pHive/epics/vulcan-local-names/`
- **First adopter:** Sosia (PANT-4433)
- **Builds on it:** connections ([#135](https://github.com/mdostal/vulcan/issues/135)), the install standard ([#136](https://github.com/mdostal/vulcan/issues/136))

Every product opens by its own name, `http://<name>.localhost`, never by a fixed port. This page
is the contract: what a running app writes, where it writes it, which names are allowed, and
which `Host` an app must accept. An app in any language that follows it works with the shared
front door. Vulcan's Node implementation of the shared piece is `lib/local-names/` (story ln-02).

The words **must**, **must not** and **should** mean what they mean in RFC 2119.

## 1. Listening

- An app **must** listen on loopback only: `127.0.0.1`, and `::1` too if it likes. Never `0.0.0.0`
  or `::`. Reaching it from another device is a separate setting the person turns on, never a
  side effect.
- An app **must** let the system pick its port at each start (listen on port `0`). A fixed port
  can be a setting, but it is **never** the default, and no product may ship with a default such
  as `3000`, `5173` or `8080`.
- A taken port is **never** a reason not to start. If a fixed port from the settings is taken,
  the app says so and starts on a port the system picks.
- An app **must** work fully without the front door, at its direct address
  `http://127.0.0.1:<port>`. A desktop window talks to its own app at that direct address.

## 2. Names

A name is one DNS label:

- lowercase letters `a-z`, digits `0-9` and `-`;
- 1 to 63 characters; it does not start or end with `-`;
- regular expression: `^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`;
- **reserved:** `localhost`, `www`, `front-door`. No app may use them.

An app's base name is its product name (`sosia`, `gigradar`). The first install that starts gets
the base name. A second install of the same product running at the same time gets `<base>-2`,
then `<base>-3`, up to `<base>-99`. An install **should** save the name it got in its own
settings and ask for that name again at its next start, so its address stays the same.

The address a person sees is:

| Front door                                        | Address                                       |
| ------------------------------------------------- | --------------------------------------------- |
| Running on port 80 (after the one yes at install) | `http://<name>.localhost`                     |
| Running on its shared port (no administrator)     | `http://<name>.localhost:<port>`              |
| Not running                                       | the direct address, `http://127.0.0.1:<port>` |

Where a browser or system does not resolve `<name>.localhost`, the app says so and offers its
direct address.

## 3. The list of running apps

### The folder

One folder per user. It is resolved in this order, and every app and the front door **must**
resolve it the same way:

1. `$LOCAL_NAMES_DIR`, when set (tests and packaging only);
2. **Linux:** `$XDG_RUNTIME_DIR/local-names` when `XDG_RUNTIME_DIR` is set (it is cleared at
   logout, so leftovers from a crash do not outlive the session); otherwise
   `/run/user/<uid>/local-names` when `/run/user/<uid>` exists and belongs to the user (so an app
   started without `XDG_RUNTIME_DIR`, from cron or a bare launcher, still finds the same list);
   otherwise `${XDG_STATE_HOME:-$HOME/.local/state}/local-names`;
3. **macOS:** `$HOME/Library/Application Support/local-names`;
4. **Windows:** `%LOCALAPPDATA%\local-names`.

The folder is mode `0700` and each file `0600`. An app that finds the folder owned by another
user **must** refuse to use it. An app that finds the folder open to group or others tightens it
to `0700`.

### The entry

When an app starts it writes one file, `<name>.json`, and when it stops it removes it. The file
holds **no keys, no tokens and nothing about the owner**:

```json
{
  "schema": 1,
  "id": "9b2f6c1e-3d4a-4f7e-8a51-0c2b7d9e4f10",
  "name": "sosia",
  "version": "1.2.0",
  "url": "http://127.0.0.1:43817",
  "pid": 81234,
  "health": "/healthz",
  "connect": "/connect",
  "started_at": "2026-12-30T15:04:05.000Z"
}
```

| Field        | Rule                                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `schema`     | The integer `1`. Any other value: the entry is ignored.                                                                                          |
| `id`         | A fresh random UUID for this run. Used so an app only ever removes its own entry.                                                                |
| `name`       | The name from section 2. **Must** equal the file name without `.json`.                                                                           |
| `version`    | The product's version, or `null`.                                                                                                                |
| `url`        | `http://` + `127.0.0.1`, `[::1]` or `localhost` + an explicit port. Nothing else is accepted, so the front door never forwards off the computer. |
| `pid`        | The process that serves `url`.                                                                                                                   |
| `health`     | A path that answers 2xx when the app is ready. Default `/healthz`.                                                                               |
| `connect`    | Where to ask for a connection (see #135), or `null`. Being listed grants nothing.                                                                |
| `started_at` | ISO 8601 time the entry was written.                                                                                                             |

Readers **must** ignore unknown fields, so later versions can add some without a new `schema`.

### Claiming a name

- Create the file **exclusively** (`O_CREAT | O_EXCL`, mode `0600`), so two apps starting at
  once cannot both win.
- If the file exists and its `pid` is alive, the name is taken. The app **must not** take it
  over. It tells the person, picks the next name (section 2) or runs at its direct address.
- If the file exists and its `pid` is gone, the entry is stale. The app removes it and claims the
  name.
- If the `pid` is alive but belongs to a different program (the system gave a crashed app's
  number to something else), the entry is stale too. A claimer treats an entry as stale when its
  `started_at` is more than 30 seconds old **and** its `health` check fails twice, one second
  apart. The age rule protects an app that is still starting.
- An app that restarts its own server inside the same process (same `pid` and `id`) may rewrite
  its entry.

### Leaving

On a normal stop the app removes `<name>.json`, but only if the `id` inside is still its own.
After a crash the file stays; because its `pid` is gone it is ignored by every reader and
replaced by the next claim.

### Reading

An entry counts as running only when it parses, its `schema` is `1`, its `name` matches its file
name, its `url` passes the rule above and its `pid` is alive. A reader that needs more (the front
door before it routes, a connection before it asks) also checks `health`: a GET of `health`
against `url` with `Host: <name>.localhost`, which must answer 2xx within one second.

The file `front-door.state.json` in the same folder belongs to the front door (section 5). It is
never an app entry: no name can contain a `.`.

## 4. The `Host` check every app runs

On **every** request and **every** WebSocket upgrade, an app accepts exactly these `Host` values
(compared lowercase, ignoring one trailing `.` on the name):

- `<its name>.localhost` with any port or none;
- `127.0.0.1:<its port>`, `localhost:<its port>` and `[::1]:<its port>`.

Anything else gets `421 Misdirected Request` and never reaches the app's own handlers. This is
what stops a web page that rebinds its DNS name to `127.0.0.1`: its browser still sends the
page's own `Host`, and the app refuses it. The front door passes the original `Host` on
unchanged, so an app behind it sees `<name>.localhost:<port>`.

The front door also adds `X-Forwarded-For`, `X-Forwarded-Host` and `X-Forwarded-Proto: http`.
An app **must not** treat these as proof of anything. They are information only.

## 5. The front door

One small reverse proxy per user, shared by every app. Vulcan ships it (`lib/local-names/`). No
product writes its own.

- **One per user.** It holds the private control socket `.fd` as a lock and publishes
  `front-door.state.json` atomically (contents
  `{ "pid", "port", "ipv6", "started_at" }`) in the user's folder. It starts with the first app
  that wants it. A second start sees the live lock and does nothing.
- **Ports.** It tries port `80` first (Linux requires the opt-in below), then the shared port `47080` (or `$LOCAL_NAMES_PORT`) and
  the nine after it, all on loopback. A port that is taken or needs an administrator is skipped
  and **left alone**: the front door never stops or takes over another program. Port 80 without
  a port in the address needs the one yes at install (story ln-03).
- **Routing.** `Host: <name>.localhost[:port]` → the running entry for `<name>` → its `url`. The
  request and answer are passed as streams (so streamed answers flow as they are written), and
  WebSocket upgrades are piped both ways.
- **Refusals.** `421` for a `Host` that is not exactly `<name>.localhost`; `404` for a name no
  running app holds; `502` when the app does not answer; `403` for a connection from another
  user of the computer (Linux: the socket owner in `/proc/net/tcp*`; macOS: `lsof`, which sees
  only the user's own sockets). Another device cannot reach it at all: it listens on loopback
  only.
- **Optional.** With the front door stopped, every app still opens at its direct address.

### Operating the front door

`startLocalApp(server, { name, frontDoor: 'auto' })` starts a detached front door. Omit
`frontDoor` for the same behavior or set it to `false` to skip startup. To inspect or
control it from a terminal, run:

```sh
vulcan local-names list --health
vulcan local-names front-door status
vulcan local-names front-door stop
vulcan local-names front-door start
```

Add `--json` for machine-readable output. Stop closes the proxy for all your apps. A later
app can start it again. The standalone `local-names front-door` runs in the foreground.

### Linux installation

By default the shared address includes `:47080` when free, even on Linux systems that
allow unprivileged low ports. For port-free URLs, run
`scripts/install-front-door --enable-port-80` from a trusted checkout with a C compiler,
sudo and libcap tools installed. Approve the system-wide installation once. Restart the
front door to use it. The installer gives `cap_net_bind_service=ep` only to
`/usr/local/libexec/vulcan-front-door`. This launcher binds loopback port 80 and drops
capabilities before executing Node with the listening sockets. If disabled or busy, the
daemon uses the shared port. To disable, run
`sudo setcap -r /usr/local/libexec/vulcan-front-door` and restart the front door.

Run `scripts/test-front-door-linux` for the isolated port checks. This requires user and
network namespaces, util-linux, Python 3, a C compiler and libcap tools.

## 6. Being listed grants nothing

The list says that an app is running and where. It gives no access to anything. Anything one app
wants from another goes through a connection the person said yes to (#135).

## 7. What Vulcan checks

`vulcan provision` gives a new product this standard from day one. `vulcan maintain` and the
check-up (#93) report, for each product:

- **fixed default port:** the product listens on a fixed port unless a setting says otherwise;
- **no name:** the product does not register a local name;
- **not on the list:** a running install of the product has no entry.

The checks live in `lib/local-names-check.mjs` and are advisory: they print under
`local names:` in the maintain report and never count as drift, so they do not fail `vulcan
maintain` or `vulcan fleet`. How each one decides:

- **fixed default port** reads up to 40 source files (root `package.json`, `vite.config.*`, then
  server-looking source files; tests, fixtures, docs, examples, `vendor/`, `dist/` and
  `node_modules/` are skipped) and reports a literal port used as the default: `PORT || 3000`,
  `PORT ?? 3000`, `os.environ.get("PORT", 8000)`, `${PORT:-3000}`, `DEFAULT_PORT = 3000`,
  `const port = 3000`, `.listen(3000)`, `.listen({ port: 3000 })`, `ListenAndServe(":8080")`,
  `run(port=5000)`, vite `server: { port: 5173 }` and `--port 5173`. Port `0` is fine.
- **no name** is reported when `.pHive/project-profile.yaml` has no `local_names: { name }` block
  (or the name is not a valid, unreserved label), and when no scanned file registers on the list
  (mentions `local-names`, `local_names` or `LOCAL_NAMES_DIR`).
- **not on the list** runs only on the machine Vulcan runs on (`vulcan maintain`, not fleet): it
  finds listening processes whose command names the product (`lsof`, `ps`) and reports them when
  the list folder has no live entry for the product's name (or `<name>-2` ...) or their pid.
  Without a running install it says so and reports nothing.

A `library` or `tool` exempt with a written `exempt_reason` (see `docs/product-standard.md`) is
not checked at all. The check-up's `local_names` piece maps the result with `localNamesPiece()`:
exempt is `not_needed`, any finding is `missing`, a read that could not tell is `unknown`, and
otherwise `there`.

## Changes to this contract

A change that would make an existing entry or app wrong needs a new `schema` number and a note
here. Adding an optional field does not.
