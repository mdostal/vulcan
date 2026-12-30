# Connections: the contract

This page is the contract for how one product connects to another (vulcan#135, PANT-4426). A
product finds the other apps on the same computer, offers to connect them, and reads or does
nothing in the other app until that app's owner says yes. The shared piece that implements it
is `lib/connections.mjs`. Products in JavaScript import or copy it; a product in another
language follows this page, which is the contract.

It builds on two other standards:

- **[Local names](https://github.com/mdostal/vulcan/issues/134)** (vulcan#134): the list of
  running apps. Each app writes one entry when it starts, and removes it when it stops. That
  list is how apps find each other. Connections read it and never write it.
- **[The product standard](product-standard.md)**, rule 4: links to other products go through
  adapters and are optional. A connection is what an adapter uses to reach the other product.

## What products do today

Read from the products' working branches on 2026-12-30 (code and docs only, nothing run). No
product finds its neighbours at run time. Each reaches them through a URL in an environment
variable or config file with a fixed loopback default (Mnemosyne `MNEMOSYNE_URL` :8477, Rolodex
`ROLODEX_URL` :4180, Cardea :8752, Anonymizer :7803, core-api :3012; the defaults already
disagree between repos), or by starting the neighbour as a stdio child (Portunus, GigRadar's
MCP). Callers prove themselves with a bearer token read from an environment variable or a file.

What this contract keeps from them:

| From              | What                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Sosia             | the owner adds a neighbour in the UI, the token is shown once and stored as a SHA-256 hash, an on/off switch, remove (`src/neighbours.ts`) |
| pantheon-v2       | per-caller scopes (`config/pantheon-callers.yaml`) and a token delivered once (`core/api/caller-token-delivery.ts`)                        |
| flayr             | keys with scopes that can be revoked and rotated (`apiKeys.ts`)                                                                            |
| Portunus, Rolodex | a human grants or denies an access request; caller writes wait for the owner                                                               |
| GigRadar          | a list of neighbours with a health path each (`plugins.manifest.json`)                                                                     |

What it replaces: the list of running apps instead of a typed address and a fixed port, the
other owner's yes instead of a copied token, the app id instead of a port.

## Words

| Word   | Means                                                                                                                        |
| ------ | ---------------------------------------------------------------------------------------------------------------------------- |
| app    | one install of a product. Two installs of the same product are two apps.                                                     |
| app id | the app's own id, made once at install and kept in its own settings. It never changes on a restart, an update or a new port. |
| entry  | the app's record in the list of running apps (local names).                                                                  |
| scope  | one thing an app may read or do in another, named by the app that owns the data: `notes.read`, `drafts.write`.               |
| ask    | a request from one app to another for a set of scopes, with one line each on why.                                            |
| grant  | the owner's yes, stored by the app that said it: which app, which scopes, when, paused or not.                               |
| key    | the secret the asking app gets with a grant. It works for one pair of apps and only for the granted scopes.                  |

A connection is one direction. "A may read B's notes" is a grant in B and a key in A. "B may
read A's contacts" is a second ask, answered by A's owner. The Connections screen shows both
directions of a pair together.

## 1. What an app says about itself

An app says nothing about itself beyond its entry in the list of running apps:

| Field     | Used for                                                                                                       |
| --------- | -------------------------------------------------------------------------------------------------------------- |
| `id`      | the app id. **Must be stable**: the app passes its kept id when it registers. A connection is stored under it. |
| `name`    | shown to people, and the app's local name                                                                      |
| `version` | shown to people                                                                                                |
| `url`     | where to reach it now (loopback, port picked at start). Read fresh, never stored.                              |
| `health`  | whether it is up                                                                                               |
| `connect` | the path of its connect endpoint (below), or `null` when it takes no connections                               |

The entry holds no keys and nothing about the owner. **Being on the list gives no access to
anything.** An app on the list with `connect: null` is shown as "on this computer, takes no
connections".

Which scopes an app offers, and what each means in plain words, is part of the other product's
adapter: the asking product knows the scope names of the products it has an adapter for. The
app that owns the data keeps its own scope list (`catalogue`) with a plain label for each, and
shows the owner **its own labels**, never text from the asking app.

## 2. How an app asks

The connect endpoint (`<url><connect>`, for example `/connect`) has four routes. All bodies
are JSON.

| Route                         | Who calls it   | Does                                                                                            |
| ----------------------------- | -------------- | ----------------------------------------------------------------------------------------------- |
| `POST <connect>/asks`         | the asking app | files an ask; answers `202 { ask_id, poll_token }` and nothing else                             |
| `GET <connect>/asks/<ask_id>` | the asking app | with `Authorization: Bearer <poll_token>`: `pending`, `denied`, or `granted` with the key, once |
| `POST <connect>/end`          | a key holder   | with its key: ends its own key at once (Disconnect from the holder's side)                      |
| `GET <connect>/check`         | a key holder   | with its key: `200 { scopes, paused }`; lets the holder show the state                          |

The ask body:

```json
{
  "from": { "id": "8b0f…", "name": "fama", "version": "1.4.0" },
  "asks": [{ "scope": "posts.read", "why": "show your flayr posts next to the drafts" }],
  "code": "optional one-time code, only for an app on another computer"
}
```

Rules for an ask:

- Unknown scopes are refused (`400 unknown_scope`); an ask with no scopes is refused.
- One open ask per asking app: a new ask replaces the open one.
- An ask expires after 15 minutes without an answer.
- The poll token only reads the answer to that one ask. It is not a key.
- The answer to an ask says nothing about the owner or the app's data.

## 3. The yes

The app that was asked shows its owner, in its own Connections screen (and, if it has one, a
notice):

> **fama** (version 1.4.0) asks to:
>
> - read your posts — _"show your flayr posts next to the drafts"_
>
> [Allow] [Allow some…] [No]

The labels ("read your posts") are the asked app's own. The why line is quoted from the asking
app and shown as a quote. The owner may allow all, some or none of the scopes.

**Only after the yes is a key made**, for that pair and only for the allowed scopes. The key is
32 random bytes. The asked app stores only its SHA-256 hash, with the grant. The asking app
receives the key once, on its next poll, and keeps it in its own private store (keychain, or a
file only the owner can read). A key that was not collected within 15 minutes is dropped with
the ask.

## 4. Using a connection

The asking app calls the other app's own API (through its adapter for that product) with:

```
Authorization: Bearer <key>
X-App-Id: <its own app id>
```

The called app checks, on **every** call, in this order:

1. the key hashes to a grant (`401 not_connected` otherwise);
2. the grant was made for that app id (`401 not_connected`);
3. the grant is not paused (`403 paused`);
4. the scope the route needs was granted (`403 scope_not_granted`).

Then it records "last used" on the grant. Nothing is cached: a grant that was paused or ended a
moment ago is refused on the very next call.

**Without a grant, nothing but the public list entry can be read.** Every route that reads or
changes data needs a key; the connect routes above reveal nothing but the answer to one's own
ask.

## 5. Pause and Disconnect

- **Pause** (either side's screen): the grant stays, but every call is refused with
  `403 paused` until the owner switches it back on. The holder learns it from its next call or
  from `GET <connect>/check`.
- **Disconnect** ends the pair, both directions, as the Connected row shows them together. The
  app deletes the grant it gave (that key is refused at once, `401`) and forgets the key it
  holds, then calls `POST <connect>/end` on the other app so that key is refused there too. If
  the other app is not running, this side still forgets its key, and the other side shows the
  grant as "not used since …" until its owner removes it.

## 6. Stored by id, never by port

Both sides store a connection under the other app's **id and name**, never its address. To call
it, the holder looks the id up in the list of running apps and uses the `url` found there.
So a connection survives a restart, an update and a new port. The local name may change (a
second install takes `fama-2`); the id does not, and the screen shows the name from the list.

An app that is not on the list is shown as **stopped** ("not running"). A grant whose app id
was not seen for 90 days is shown as **missing**, with Disconnect offered. Neither stops
anything else from working: links stay optional.

## 7. More than was agreed

An app's update may need more scopes. It must **ask again** for the new ones; the grant is never
widened without a new yes. Until the yes, the old scopes keep working and a call that needs a
new scope gets `403 scope_not_granted`, which the adapter treats as "not connected for this"
and the product keeps working without it.

## 8. Somewhere else

An app on another computer is **never found by scanning the network**: no broadcast, no mDNS,
no port scan. It is added by hand:

1. In the asked app, the owner chooses "Let an app on another computer connect". The app shows
   a **one-time code** (valid 10 minutes, one use) and the address it can be reached at. Being
   reachable from another computer is a separate choice the owner makes (for example a private
   network); this contract never opens it as a side effect.
2. In the asking app, the owner types that address and the code. The asking app sends an ask
   with the `code`.
3. An ask from off this computer without a valid code is refused (`403 code_required`). With a
   code it still needs the yes (step 3); the code only stands in for being found.

The holder stores a remote connection by app id with the typed address, since it is not on the
list. Remote calls need TLS, or a private network the owner chose.

## 9. The Connections screen

Every product has a **Connections** screen in its settings, with four parts:

| Part             | Shows                                                                                                                                   |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Asks for you     | open asks from other apps, with Allow, Allow some and No                                                                                |
| On this computer | apps on the list that are not connected yet, each with **Connect**; new ones appear without a restart                                   |
| Connected        | per app: what it may read or do here, what this app may do there, last used, running / stopped / missing, a pause switch and Disconnect |
| Somewhere else   | remote connections, "Add by address and code", and "Let an app on another computer connect"                                             |

`connectionsView()` in the shared piece computes these parts from the list and the store, so
every product's screen shows the same thing.

## The shared piece

`lib/connections.mjs` has no dependencies beyond Node. It holds:

- `createConnectionStore({ file, self, catalogue })`: asks, the yes, grants, held keys, pause,
  Disconnect, one-time codes, and the per-call check (`authorize`). Writes its file owner-only.
- `createConnectHandler(store)`: the four connect routes as one framework-free function, so a
  product mounts it in Fastify, Express or a bare `http` server.
- `connectionsView({ apps, store })`: the four parts of the screen.
- `watchApps(listApps, onChange)`: tells the screen when an app joins or leaves the list.

The list of running apps itself is read with the local-names piece (`listLive` in
`lib/local-names/registry.mjs`, vulcan#134); `connectionsView` and `watchApps` take its
output, so the two stay separate.

## How Vulcan checks it

`connections` is the fifth item of the [product standard](product-standard.md). A product
declares it in `.pHive/project-profile.yaml`:

```yaml
product_standard:
  connections: Connections screen in settings, uses vulcan lib/connections.mjs
```

`vulcan provision` scaffolds it as `unknown`, `vulcan maintain` reports it with the other four,
and the [check-up](checkup.md) reads it in the `connections` row. A library or tool exempt from
the standard is exempt from this too.
