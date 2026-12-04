<p align="center">
  <img src="frontend/public/pwa-192x192.png" alt="awful.chat" width="120" height="120">
</p>

<h1 align="center">awful.chat</h1>

<p align="center">
  Private, peer-to-peer chat with voice, video and file sharing.<br>
  No accounts, no phone numbers, no server that can read your messages.
</p>

<p align="center">
  <a href="https://github.com/awful-org/awful.chat/actions/workflows/ci.yml"><img src="https://github.com/awful-org/awful.chat/actions/workflows/ci.yml/badge.svg" alt="ci"></a>
  <a href="https://github.com/awful-org/awful.chat/actions/workflows/security.yml"><img src="https://github.com/awful-org/awful.chat/actions/workflows/security.yml/badge.svg" alt="security"></a>
</p>

Your identity is a BIP39 mnemonic that never leaves your device. Messages
travel peer-to-peer over libp2p with end-to-end encryption, files move
browser-to-browser over WebTorrent, and voice is direct WebRTC. The servers
you (or anyone) can self-host only introduce peers to each other and route
group video, which is end-to-end encrypted too.

## Features

- **Rooms** with text and voice channels, message history that syncs
  peer-to-peer, replies, emoji
  reactions, Discord-style markdown (bold, italic, underline, strikethrough,
  spoilers, quotes, lists, code blocks with syntax highlighting), typing
  indicators, and link previews.
- **Invites by short code**: six characters you read out, send or show as a
  QR, letting in only the people (up to 25) and minutes (up to 30) you
  choose. Each room also has a permanent link, folded away behind a warning:
  it never expires and lets in whoever it reaches.
- **Direct messages** with an offline queue, delivery and read receipts, a
  phonebook of saved contacts, and message requests: a DM from a stranger
  waits under Requests, without notifying and without telling them it
  arrived or was read, until you accept it. A soft block, kept on your
  device and told to nobody, refuses someone's DMs, folds their room
  messages and keeps your voice from them.
- **@Mentions** with autocomplete: tamper-proof (they ride inside the signed
  message), rename-proof (always show the current name), and the mentioned
  person gets a highlighted message and a notification.
- **Voice calls**, fully peer-to-peer, with optional neural noise
  suppression (DeepFilterNet3 by default, or DTLN) and per-peer volume.
- **Camera and screen share** at 30 fps through a self-hosted SFU, end-to-end
  encrypted so the SFU cannot see them: sharing is opt-in to watch, the sharer sees who is watching, and a streamers-only
  view hides everyone without video. Screen-share audio is scoped to the
  shared window where the OS/browser allow it (Windows 11 / macOS 14.2+ on
  a recent Chrome); everywhere else - including Linux and Firefox - audio
  is only sent once the browser confirms it will not echo, and is withheld
  by default otherwise (opt-in in Settings > Camera & audio).
- **Files and media**: WebTorrent transfers with no public trackers, inline
  images, video, audio and GIFs, and a GIF picker with saved favorites.
- **Profiles**: avatar, banner (image or GIF), a colored tag chip, bio, and
  name effects (gradient, shimmer, glow, rainbow), and optionally a separate
  profile per room, which messages, member lists and call tiles follow there.
- **Plugins**: instance-level, Minecraft-mods style. Drop a folder or point
  `PLUGIN_SOURCES` at GitHub repos and redeploy; ships with `/wheel`,
  `/poll`, `/ping` and `/app`, with more at
  [awful-org/awfully-awesome](https://github.com/awful-org/awfully-awesome).
  See [frontend/plugins/README.md](frontend/plugins/README.md).
- **Apps**: `/app <url> [anything]` opens any website as a tile in the call,
  in a sandbox, after a notice that it sees your IP. Sites that speak
  [the awful contract](docs/awful-contract.md) learn the session and who is
  playing - never who anyone is.
- **Multi-device**: several devices on one identity, QR device sync,
  encrypted backups, and optional biometric unlock (fingerprint or security
  key via WebAuthn PRF).
- **Encrypted at rest**: every content-bearing record in the local database
  is AES-GCM ciphertext keyed off your identity - locked, stolen, or
  forensically carved, message bodies, files and profiles are noise. (Sync
  bookkeeping - room codes, sender ids, lamport counters - stays readable;
  it is what lets devices sync without decrypting anything.) An optional duress password typed at the
  unlock screen silently erases the device and shows a fresh install;
  your account survives elsewhere via the recovery phrase. This composes
  with, not replaces, your OS's full-disk encryption.
- **Installable PWA**: opens offline with your full history; sending waits
  for peers.
- **Two pages that need no account**, optional and off unless an instance
  turns them on (`USE_QS`, `USE_QC`): `/qs` hands a file to one person or
  several over a peer-to-peer link that is never uploaded anywhere, with a
  one-time switch that closes the link once it has delivered; `/qc` is a call
  with no room and no account, under a throwaway identity in a database
  deleted when the tab closes.

## How private is it, exactly

| Traffic | Path | Who can read it |
| --- | --- | --- |
| Messages, DMs, files | peer-to-peer (relay forwards ciphertext) | only participants |
| Voice | direct WebRTC between peers | only participants |
| Camera / screen share | mediasoup SFU (forwards end-to-end encrypted frames) | only participants |

Camera, screen share and screen-share audio go through the SFU, but each frame
is encrypted in the browser with a key only the people in the room hold, so
whoever runs that server cannot see or hear them. It still learns who is in a
call, from which address, when and for how long, and how much each person
sends (frame sizes and timing). The video key comes from the room's secret,
so there is no forward secrecy: someone who holds that secret and a recording
can decrypt the recording. A browser that cannot encrypt video sends and shows
none, and someone on an older build gets no video to or from updated people
until they reload. Checked in Chromium and Firefox; Safari and iPhone are not
verified yet. Text, DMs, files and voice never touch the SFU. The design and
its limits are in [docs/design/video-e2ee.md](docs/design/video-e2ee.md).

All of this rests on the app code, and the instance serves it: a malicious
instance can serve a modified app. Run your own instance, or use one run by
someone you trust.

## Architecture

```
frontend/   Svelte 5 + Vite PWA - the app
relay/      Go libp2p relay: circuit relay v2, rendezvous, DM mailbox, short codes, push, /og, /klipy, /turn-credentials
sfu/        mediasoup SFU (Node) for group video and screen share
coturn      TURN server for voice fallback (compose only, stock image)
```

- **Text** goes to each member of a room over a direct channel sealed with
  the room's key; the relay forwards encrypted frames it cannot read (noise,
  e2e between peers). History syncs peer-to-peer via lamport watermarks.
- **DMs** are direct libp2p streams with tagged envelopes (chat, delivery
  ack, read ack) and an offline queue retried when the peer returns.
- **Files** are WebTorrent over the peers' own WebRTC connections, signalled
  through libp2p; there are no trackers, peers are introduced by the room.
  Attachments are encrypted before they are seeded, and the ciphertext is
  kept on the device (OPFS, where the browser allows) and re-seeded after a
  restart.
- **Identity** is BIP39 mnemonic to ed25519 to did:key, encrypted at rest.
  Each device carries its own libp2p key, separate from the identity key, and
  proves which did:key is behind its peerId by signing the binding.

Full data model, sync protocol, wire formats and crypto details:
[docs/spec.md](docs/spec.md). Plugin surface design:
[docs/plugin-surface.md](docs/plugin-surface.md). What a website does to run
as an app: [docs/awful-contract.md](docs/awful-contract.md).

## Development

```sh
docker compose -f docker-compose.dev.yml up   # relay + frontend + sfu
# frontend: http://localhost:5173
```

Or run pieces directly:

```sh
cd frontend && pnpm install && pnpm dev
cd relay && go run .
cd sfu && npm install && npm run dev
```

`frontend`'s `pnpm install` points git at this repo's hooks for you. Anyone
working only on the relay, the SFU or the dashboard never runs it, so do it
once by hand:

```sh
git config core.hooksPath .githooks
```

The one hook there refuses to commit plugin folders that are not already
tracked: fetched plugins live in `frontend/plugins/` but belong to other
repositories, and they cannot be gitignored (Tailwind honours ignore rules, so
an ignored plugin would ship with none of its CSS).

Tests and checks:

```sh
cd frontend && pnpm test    # vitest: crypto, peer auth, dm codec, storage,
                            # wire types, plugins, mentions, profile validation
cd frontend && pnpm check   # svelte-check + tsc
cd relay && go test ./...   # rendezvous, mailbox, short codes, push, TURN
cd sfu && npm test          # join signatures, sessions, limits, telemetry
```

Noise suppression defaults to DeepFilterNet3, from the
`@workadventure/noise-suppression` package, running in an AudioWorklet at
48 kHz; DTLN can be chosen instead in Settings > Camera & audio. When DeepFilterNet3
cannot run (audio hardware at another rate, no AudioWorklet or WebAssembly
SIMD, a failed load, or overload) the call falls back to DTLN, and when DTLN
cannot run either, to the browser's own suppression. Each fallback shows a
notice and lasts only for that call: the next join, or a change to the
setting, tries the chosen engine again, and the saved setting never changes.
DeepFilterNet3's WebAssembly and model (about 12 MB) download the first time
suppression is used; joining a call waits for them for up to 15 seconds, and
past that the call uses DTLN while the download finishes for the next one.
Settings > Camera & audio > Advanced settings has DeepFilterNet3's strength while
speaking and in pauses. Each change rebuilds the model with the new values
when the slider is released, so a call or mic test on it goes quiet for a
moment while that happens.

The DTLN noise-suppression worklet is built in a separate repo,
[dtln-rs-web](https://github.com/FlavioZanoni/dtln-rs-web). Both
`frontend/public/audio-worklet.js` and `frontend/src/lib/audio/worklet-url.ts`
are generated from it - never edit either by hand:

```sh
cd ../dtln && npm run sync   # rebuild, copy the bundle here, and stamp a
                             # fresh ?v= hash into worklet-url.ts
```

That hash is load-bearing: the service worker caches the worklet forever, so a
new build without a new URL never reaches anyone who has opened the app before.
The dtln repo's own page (`npm run serve`) self-checks the worklet - worth
running before syncing, since a broken worklet fails silently rather than
loudly.

The generated model bundle runs inside `frontend/src/lib/audio/dtln-worker.ts`,
not on the audio rendering thread. `dtln-bridge-worklet.ts` transfers batches
of samples to that worker and buffers its output. Model inference can exceed
a single render quantum, so running it directly in an AudioWorklet causes
dropouts even when its average CPU usage is acceptable. A bounded queue and
a short output cushion absorb that variation; a worker that cannot keep up
switches the rest of the call to browser suppression.
The adapter preserves the generated model and its resampler without editing
either generated file. Buffering adds roughly 32 ms at 48 kHz, plus batching
and the model's existing latency.

## Self-hosting

One Linux server with Docker and a domain is enough. `docker-compose.yml`
runs the whole instance - relay, SFU, coturn, the frontend, and Traefik in
front of them with certificates from Let's Encrypt:

```bash
git clone https://github.com/awful-org/awful.chat.git
cd awful.chat && cp .env.example .env    # set DOMAIN, ANNOUNCED_IP, TURN_SECRET
docker compose up -d
```

The first `up` builds the images, which takes several minutes. When
`docker compose ps` shows every service running (relay and traefik
`healthy`), open `https://<DOMAIN>`.

Already running [Dokploy](https://dokploy.com)? Use
`docker-compose.dokploy.yml` instead: the same services, routed by Dokploy's
own Traefik. See [Behind Dokploy](#behind-dokploy) below.

#### Before the first `up`

- **A domain of its own.** Prefer a name used for nothing else, such as
  `chat.example.com`. The app sends `Strict-Transport-Security` with
  `includeSubDomains` for two years, so a browser that has visited the
  instance refuses plain http on `DOMAIN` and on every name under it. On a
  bare `example.com` that covers all your other subdomains.
- **DNS.** An A record for `DOMAIN` and one for `relay.DOMAIN` (or your
  `RELAY_DOMAIN`), both pointing at the server. Certificates are requested
  on first start and fail without them. Do not add AAAA records unless
  Docker on that host is set up for IPv6: with the userland proxy off (next
  point) and an IPv4-only Docker network, nothing answers on the IPv6
  address, and Let's Encrypt validates over IPv6 whenever a AAAA record
  exists. No CDN in front either: TURN and the media ports are UDP, and the
  per-client limits expect Traefik to see client addresses directly.
- **Firewall.** 80 and 443 tcp; 3478 tcp and udp (TURN); the SFU media range
  `SFU_RTC_MIN_PORT`-`SFU_RTC_MAX_PORT`, 61000-61499 by default, **tcp and
  udp**; coturn's relay range `TURN_MIN_PORT`-`TURN_MAX_PORT`, 49152-50151 by
  default, udp only. 5349 tcp and udp only once TURN over TLS is configured
  ([TURN](#turn)). The details are under the variables table below.
- **Docker's userland proxy off.** Put `{"userland-proxy": false}` in
  `/etc/docker/daemon.json` and restart docker. Without it docker spawns one
  proxy process per published port per protocol: the SFU media range (500
  ports, published for both UDP and TCP) measured at 2000 processes and 8.4
  GB of RAM, which will OOM a small VPS. With the flag off, the range uses
  iptables DNAT instead, which costs nothing.
- **Memory.** The frontend image build peaked at about 3.7 GB resident in
  one measurement. A 2 GB VPS needs swap for it (2 GB or more) before the
  first `up`; the running instance needs far less.
- **Docker Engine 25 or newer and Docker Compose v2.25 or newer** (`docker
  version`, `docker compose version`). Docker's own packages ship current
  ones; a distribution's older `docker.io` package may not.

`.env` needs three values. `DOMAIN` and `ANNOUNCED_IP` are the domain and the
server's public IPv4 address; `TURN_SECRET` is generated with `openssl rand
-hex 32`. All three are empty in `.env.example`, and `up` stops with a
message naming whichever is still missing. `ACME_EMAIL` is optional.
Everything else has a default.
`VITE_API_URL` and `VITE_RELAY_MULTIADDR` stay empty: the compose derives the
relay's address from `DOMAIN`, and the frontend container asks the relay for
its peerId (which only exists once the relay has generated its key on the
first start) when it starts.

#### Checking it

```bash
docker compose ps                         # relay and traefik "healthy"
docker compose logs traefik               # certificate errors show here
curl -sS https://<DOMAIN>/config.json     # relayMultiaddr ends in /p2p/12D3KooW...
curl -sS https://relay.<DOMAIN>/turn-credentials
docker compose logs relay | grep TRUSTED  # "trusting traefik at [...]"
```

The relay's `TRUSTED_PROXY_CIDRS` defaults to `traefik`, the service in this
file, and Traefik replaces any `X-Forwarded-For` a client sends with the
address the connection came from, so the relay's per-client limits key on
the real client and cannot be dodged by forging the header. The libp2p
WebSocket is capped per client at Traefik itself (`RELAY_CONNS_PER_IP`,
`RELAY_DIALS_PER_MINUTE`): see [deploy/README.md](deploy/README.md), "The
libp2p side cannot see client addresses". That is why the proxy is Traefik
rather than Caddy: Caddy has no per-client connection cap.

Traefik never holds the Docker socket. It reads container labels through
`docker-api`, a proxy that refuses every request that changes anything, on a
network nothing else joins. Read-only is not harmless: if Traefik itself were
compromised, it could read every container's environment, logs and files on
that host through the proxy, though not start or change one. Give the
instance its own server if other containers there hold anything sensitive.

To update: `git pull && docker compose up -d --build`.

#### Behind Dokploy

`docker-compose.dokploy.yml` expects Dokploy's Traefik (container
`dokploy-traefik`, entrypoints `web` and `websecure`, resolver `letsencrypt`)
and its external `dokploy-network`. `docker-compose.yml` takes its services
from that file with `extends`, labels included, so the routes, middlewares
and hardening are written once and a change to a service reaches both. The
differences with Dokploy: `VITE_API_URL` and `VITE_RELAY_MULTIADDR` must be
set by hand (read the peerId from `docker compose logs relay` after the
first deploy, then redeploy the frontend), `STACK` must be unique per stack,
and the prerequisites above about the userland proxy, firewall and memory
apply the same way.

#### Configuration

`VITE_API_URL`, `VITE_RELAY_MULTIADDR` and the two SFU variables are the
instance's own addresses. They are NOT compiled into the app: the frontend
container writes them to `/config.json` when it starts and the app reads that
as it starts (from the copy it kept last time, if it has one, until the fresh
read lands a moment later), so changing one takes a restart rather than a
rebuild. The two optional pages, `USE_QS` and `USE_QC`, ride the same file and
behave the same way: `docker compose up -d frontend` is enough, and `curl
https://<domain>/config.json` says which of them an instance is serving.

That is also what makes a build checkable. Two instances running the *same
build* - same commit and the same `PLUGIN_SOURCES`, since plugins compile in -
now serve byte-identical JavaScript however differently they are configured,
so a hash published for a commit can be compared against what a running
instance actually serves (see
[awful-verify](https://github.com/awful-org/awful-verify)). Two things still
belong to the build rather than the instance: the commit itself, inlined as
`__APP_COMMIT__` so the app can say what it is running, and the plugin set.

Nothing has to be configured for either. The frontend image builds from the
repo root so `.git` is reachable, and the build reads the refs and the origin
remote directly - no git binary, and nothing for a deployment to set. A build
whose context holds no repository declares no commit.

| Variable | Required | What it is |
| --- | --- | --- |
| `DOMAIN` | yes | public domain of the instance; the app is served at `https://<DOMAIN>` and the relay at `https://relay.<DOMAIN>` |
| `RELAY_DOMAIN` | no | hostname the relay is served on; defaults to `relay.<DOMAIN>`. Set it when the relay lives under another name (a `dev-relay.example.com`); with the Dokploy file, also point `VITE_API_URL` and `VITE_RELAY_MULTIADDR` at the same name |
| `STACK` | no (Dokploy: yes if two stacks share one server) | unique prefix for this deployment's traefik router/service/middleware names, default `awful`. Traefik names are GLOBAL across every compose project behind one dokploy - a second stack reusing them takes the first one down. A second stack on the same box must also move its ports: `SFU_RTC_MIN_PORT`/`SFU_RTC_MAX_PORT`, `TURN_PORT` + `TURN_MIN_PORT`/`TURN_MAX_PORT` (coturn is host-network; set `TURN_URLS` to match the moved `TURN_PORT`) |
| `ANNOUNCED_IP` | yes | the server's public IP (SFU and coturn announce it) |
| `ACME_EMAIL` | no | `docker-compose.yml` only: contact address on the Let's Encrypt account |
| `ACME_CA_SERVER` | no | `docker-compose.yml` only: ACME directory, default Let's Encrypt production. Let's Encrypt staging (`https://acme-staging-v02.api.letsencrypt.org/directory`) for a trial run; delete the `letsencrypt` volume when switching back |
| `PUBLIC_HTTP_PORT` / `PUBLIC_HTTPS_PORT` | no | `docker-compose.yml` only: host ports Traefik is published on, default 80 and 443. Only for testing the proxy next to something that holds them: on other ports certificates cannot be issued (validated on 80), and the relay and the SFU refuse the app, because they accept only the origin `https://<DOMAIN>` with no port |
| `VITE_API_URL` | Dokploy only | relay API origin, e.g. `https://relay.<domain>`. `docker-compose.yml` defaults it to `https://<RELAY_DOMAIN>` |
| `VITE_RELAY_MULTIADDR` | Dokploy only | the relay's libp2p multiaddr shown on boot. `docker-compose.yml` builds it from `RELAY_DOMAIN` and the peerId the relay reports when the frontend starts |
| `TURN_SECRET` | yes | shared secret between the relay and coturn (`openssl rand -hex 32`); coturn refuses to start without it |
| `TURN_HOST` | no (yes behind a CDN) | hostname the relay puts in the TURN urls it mints; defaults to `DOMAIN`. Set it whenever `DOMAIN` is proxied: a CDN forwards HTTP, not UDP or raw TCP, so TURN points at something that cannot serve it and every allocation times out while the credential fetch still succeeds. Point it at a name that resolves to the server itself, usually the relay's |
| `TURN_PORT` | no | port coturn listens on, default 3478. The relay builds its TURN urls from it, so moving one moves both |
| `VITE_SFU_URL` | no | SFU websocket URL, defaults to `/sfu` on the app origin |
| `VITE_SFU_URLS` | no | several SFUs, comma-separated (below) |
| `KLIPY_API_KEY` | no | enables the GIF picker (klipy.co) |
| `PLUGIN_SOURCES` | no | plugins fetched at build time, see the [plugin guide](frontend/plugins/README.md) |
| `TURN_URLS` | no | the TURN URL list served to clients, comma-separated (below) |
| `SFU_RTC_MIN_PORT` / `SFU_RTC_MAX_PORT` | no | SFU media range, published and allocated from (default 61000-61499) |
| `TURN_MIN_PORT` / `TURN_MAX_PORT` | no | coturn relay range, one port per allocation (default 49152-50151) |
| `TURN_TOTAL_QUOTA` / `TURN_USER_QUOTA` | no | concurrent TURN allocations, server-wide (default 900) and per credential id (default 12). The credentials the relay hands one address carry at most seven ids between them, so one address holds at most seven times the per-id quota (below) |
| `PLUGIN_PROXY_HOSTS` | no | hostnames plugins may reach through the relay's `/plugin-proxy` and `/plugin-stream` (the streaming variant, for media a CDN will not serve cross-origin) |
| `PLUGIN_PROXY_SECRETS` | no | `NAME@host?param=value` list (e.g. `STEAM@api.steampowered.com?key=...`); plugins put `{{secret:NAME}}` as the whole value of that query parameter, and the relay substitutes it server-side only on that host. `NAME@host/path/prefix?param=value` also restricts the path. The older `NAME@host=value` form is no longer substituted |
| `RELAY_MAX_CONNS` / `RELAY_GOMEMLIMIT` | no | how many connections (open tabs) the relay holds at once, default 2048, with four times as many relayed circuits, and the relay's soft memory limit, default 768MiB. Past the first, new connections are refused and retried rather than open tabs dropped. See [deploy/README.md](deploy/README.md), "Relay capacity" |
| `TELEMETRY_ENABLED` | no | `1` makes the relay accept a diagnostic bundle at `POST /telemetry` and staple its own view of the uploader. Unset answers 204, stores nothing, and the app hides its Upload button |
| `TELEMETRY_ADMIN_TOKEN` | no | bearer token for `GET /telemetry/list` and `/telemetry/get`, which the [dashboard](dashboard/README.md) reads. Unset makes both answer 404 |
| `TELEMETRY_DIR` | no | where bundles are stored, default `/app/data/telemetry` inside the relay's data volume |
| `PUSH_ENABLED` | no | Web Push, **on by default**. The relay wakes a subscribed device when its mailbox receives a DM, with a push carrying no content (`{"t":"mail"}`, at most one per box per minute, and one per device until that device collects or an hour passes). `0` turns it off: `/push/config` answers `enabled: false` and the subscribe routes 404. What it discloses is in [deploy/README.md](deploy/README.md) |
| `PUSH_ALLOWED_HOSTS` | no | push services the relay will send wake-ups to, comma-separated, `*.` for subdomains. Unset means `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `web.push.apple.com`, `*.push.apple.com`, `*.notify.windows.com`; setting it replaces that list, and `*` allows any https host |
| `PUSH_CONTACT` | no | `mailto:` contact in the VAPID header, which is how a push vendor reaches you about your instance. Defaults to `mailto:admin@<DOMAIN>` |
| `SFU_MAX_ROOMS` | no | concurrent rooms one SFU will hold, default 250. Past it a join is refused rather than degrading every call already running |
| `SFU_REJOIN_PROBE_MS` | no | how often a client is probed to confirm its SFU session is still live, default 3000 |
| `TURN_REALM` | no | coturn realm, defaults to `DOMAIN` |
| `TURN_ALT_PORT` | no | coturn's alternate listening port, default 5349. Host-wide like `TURN_PORT`, so a second stack on one box must move it too |
| `TRUSTED_PROXY_CIDRS` | no | comma-separated CIDRs, addresses or hostnames whose `X-Forwarded-For` the relay believes. Empty trusts nothing (every request is keyed on its socket peer). `docker-compose.yml` defaults it to `traefik` (its own proxy service), the dokploy compose to `dokploy-traefik`; a hostname is re-resolved every 30s so it survives Traefik being recreated. Name your own proxy if it differs, and add a CDN's ranges when one sits in front. `private` restores the old trust-every-private-range behaviour |
| `PLUGIN_SOURCES_ALLOW_UNPINNED` | no | `1` allows a plugin source that names no commit, or only an abbreviated sha (a pin is the whole 40-character sha). Leave it off: plugins compile into the bundle, so an unpinned source can ship different code on the next build with no diff to review |
| `SFU_TELEMETRY` | no | `1` answers a client's `ms:diag` with a live snapshot and prints one `[sfu-telemetry]` line per room per sweep to the SFU log |
| `SFU_ALLOWED_ORIGINS` | no | extra origins the SFU accepts a signalling socket from, besides `https://<DOMAIN>` (the compose passes `DOMAIN` to the SFU for this). Required on an SFU satellite, where it is the main instance's origin |
| `SFU_DIAG_MIN_INTERVAL_MS` | no | floor between one peer's `ms:diag` requests, default 10000 |
| `USE_QS` | no | `1` serves `/qs`, which hands a file to one person or several with no account: the bytes go peer to peer and are never uploaded anywhere, everyone holding the link serves what they have finished, and a one-time switch closes the link as soon as it has delivered. Unset answers that path with the landing page, and the app never mentions the feature |
| `WHATS_NEW` | no | On by default. At start the frontend container asks GitHub's API for the last ten pull requests merged into `main` of the repository the build came from, and serves them as `/whats-new.json` for Settings > What's new. Users' browsers never contact GitHub: they read the instance's own copy. `0` stops the server asking; the tab then shows nothing |
| `USE_QC` | no | `1` serves `/qc`, a call with no room and no account: camera, screen share and text chat under a throwaway identity in a database deleted when the tab closes. An identity already on the device can be used instead, and the call stays just as disposable. Unset answers that path with the landing page |

Firewall: open 80/443 (web), 3478 tcp+udp (TURN), 5349 tcp+udp (TURN TLS,
when configured), the SFU media range **tcp and udp**
(`SFU_RTC_MIN_PORT`-`SFU_RTC_MAX_PORT`, 61000-61499 by default) and coturn's
relay range udp only (`TURN_MIN_PORT`-`TURN_MAX_PORT`, 49152-50151 by
default; coturn runs with `--no-tcp-relay`).

Both protocols on the SFU range, not just udp. Udp carries the media for
almost everyone, so a udp-only rule looks healthy right up until a peer
behind a firewall that permits nothing else needs ice-tcp, and then that one
peer has no path while every other peer in the call is fine.

The SFU media range must stay above 60999. Linux ephemeral ports span 32768-60999
by default, and docker binds every port in the range when the container starts.
If a single port is already in use by an outbound connection (common after a
reboot), the whole SFU fails to start. A range inside the ephemeral window makes
the SFU start fail at random; ranges above 60999 avoid this entirely.

Both ranges are capacity ceilings, not formalities: one coturn port per
relayed peer, and past the end calls fail outright rather than degrading.

If updating an existing instance to a new deployment, open the SFU media range
(default 61000-61499) in your firewall before redeploying, since the default
range changed from 40000-40499.

### Upgrading an existing instance

The relay container runs as a non-root user (uid 1000) since 2026-08-28. A
`relay_data` volume created by an older deploy is owned by root, and the relay
cannot read its identity key from it - which would change the relay's peerId
and break every client's `VITE_RELAY_MULTIADDR`. Fix the ownership once,
before the first deploy of the new image:

```bash
docker run --rm -v <project>_relay_data:/data alpine chown -R 1000:1000 /data
```

(`docker volume ls | grep relay_data` shows the exact volume name.)

### TURN

`TURN_SECRET` is shared between the relay and coturn. The relay's
`/turn-credentials` endpoint mints a short-lived HMAC credential per client
(coturn's REST convention, 2 hour expiry) and coturn verifies it with
`--use-auth-secret`, so no TURN password ships in the JavaScript bundle.

This is not optional hardening. The bundle used to carry a permanent
`awful:awful`, readable by anyone who opened the JS, which made the server an
open relay for the whole internet - and the people that hurts first are the
ones who need TURN at all. Mobile and CGNAT users cannot connect directly, so
they are the ones who end up relayed, and the relay port range is finite: a
stranger exhausting it does not slow them down, it locks them out.

Minted credentials alone do not stop that, because anyone can ask for one. So
the relay hands one address at most seven live credentials (25 per IPv6 /48)
and gives its newest out again past that, and every credential it hands one
address carries one of the same seven ids (25 for a /48). coturn's
`--user-quota` caps the allocations under each id at 12, whatever the
credential's expiry, and `--total-quota` (900 by default, inside the 1000-port
range) is the pool. The ids are what make that a cap: coturn checks a
credential's expiry only when an allocation is made, and an allocation kept
refreshed outlives it, so while every credential had an id of its own one
address could gather the whole pool in a day. Now one address holds at most
84 allocations however long it keeps at it, and one IPv6 /48 300, so filling
the pool takes about eleven addresses (or three /48s) at once, where it used
to take one address a minute. The browsers behind one busy address share the
limit too: all of them are handed its newest credential, and share its 12
allocations for new connections. Raise `TURN_TOTAL_QUOTA` with the port range,
and keep it ten times what one address can hold.

**When TURN times out.** The credential fetch succeeding proves nothing: it
comes from the relay, and the allocation goes to coturn. If a bundle shows
`ice.turn.fail` with `branch: "allocate"` and `outcome: "timeout"` while
`ice.turn.ok` is right beside it, check where the minted url actually points
before touching coturn. `dig +short <the TURN host>` against the server's own
IP answers it: a CDN address there means clients are sending STUN to a proxy
that only speaks HTTP, and `TURN_HOST` is the fix, not the firewall.

**More than one TURN server.** Put a comma-separated list in `TURN_URLS`. ICE
gathers a candidate from every entry at once and uses whichever connects
first, so a server near a group of users improves both their connect time and
their relayed latency. Each server runs coturn with the same `TURN_SECRET` and
nothing else in common, so one can live on somebody else's VPS entirely.

**TLS.** `turns:` on 5349 is what gets through restrictive mobile carriers.
Point `TURN_TLS_DIR` at a directory holding `fullchain.pem` and `privkey.pem`,
set `TURN_TLS_ARGS`, and uncomment the volume in the compose file (with
`docker-compose.yml`, add `volumes: ["${TURN_TLS_DIR}:/certs:ro"]` under its
`coturn` service instead, so the Dokploy file stays as it is). Neither compose
writes those files: the certificate Traefik obtains lives inside its
`acme.json`, not as PEM files coturn can read. Traefik holds 443 on the host,
so `turns:` cannot also live there without a second address.

### More than one SFU

`VITE_SFU_URLS` takes a comma-separated list. Each room is placed on ONE of
them by hashing its room code, so every participant resolves the same server
with no coordination and no extra round trip.

It spreads rooms, not participants: a single room cannot straddle two SFUs
(there is no router cascading between instances), so a room is only as fast as
the server it lands on. The useful arrangement is one SFU near each cluster of
users. Adding a server moves only its own share of rooms - placement is
rendezvous hashing, not modulo - and never disturbs a call in progress, since
the URL is resolved once at join.

Each SFU needs its own host, its own `ANNOUNCED_IP` and its own open media
range.

### Diagnosing a connection bug

Connection, peer and call failures used to be undiagnosable after the fact. The
detail existed - a 17-variant status union, three counter bags, per-peer WebRTC
state - and every bit of it was destroyed within ten seconds, or swallowed in an
empty `catch`.

Each tab now keeps a bounded flight recorder in memory, always on from boot. It
holds the last 4096 structured events and nothing leaves the tab until you say
so. To read one:

1. Reproduce the failure. Do not reload: a reload starts a new session.
2. Open **Settings > Diagnostics** and press **Export bundle**. Do this in every
   tab that saw the problem - the interesting failures are the asymmetric ones,
   where A sees B and B never saw A, and one bundle cannot show that.
3. Optional, for a crash or a wedge you cannot catch live: turn **Keep
   diagnostics across reloads** on first. Chunks are sealed on disk like every
   other store, three sessions and 8 MB, and never ride device sync or a backup.
4. Optional, on your own instance: set `TELEMETRY_ENABLED=1` on the relay, and
   the user turns **Allow upload to this instance** on. The relay then staples
   its OWN view of that peer to the bundle - registration outcomes and the real
   reason a rendezvous stream closed, which the client cannot know. It keeps a
   peer's events for half an hour after the last one, so upload soon after the
   problem. Read `docs/spec.md` "Server Privacy" first: this is a real
   disclosure change.
5. Set `SFU_TELEMETRY=1` for the third vantage, and capture the container logs
   with timestamps: `docker logs -t <sfu>` and `docker logs -t <relay>`.

Then open the operator console and drop the bundles and the logs in:

```sh
cd dashboard && pnpm install && pnpm dev     # http://localhost:5174
```

It merges the vantages into one clock-corrected timeline, reconstructs the
topology over time, and names what failed. See [dashboard/README.md](dashboard/README.md).
The console is NOT deployed and must never be exposed publicly.

A bundle carries no room code, no `did:key`, no message or file content and no
ICE candidate address. It does carry full peerIds, which the relay and the SFU
already have.

## License

[Apache 2.0](LICENSE). Community plugins in
[awful-org/awfully-awesome](https://github.com/awful-org/awfully-awesome) are
MIT.

---

Run your own, read the code, trust no one's server, including ours.
