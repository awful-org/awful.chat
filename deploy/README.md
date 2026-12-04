# Adding servers to an instance

The main instance (`docker-compose.yml` at the repo root, or
`docker-compose.dokploy.yml` behind Dokploy) runs everything on one box. Two
of those pieces can be multiplied and put closer to your users: **TURN** and
the **SFU**.

|  | What it buys | What it really costs |
| --- | --- | --- |
| Extra TURN | Faster connects and lower relayed latency for peers near it. | The shared secret, visible IP and connection timing for every peer connection of every client worldwide, and open relay abuse risk (size `--total-quota` and `--user-quota` accordingly). A server that stops answering costs an ICE timeout instead of failing fast. |
| Extra SFU | Rooms spread across servers, each room served by the one it hashes to. | A frontend restart, and rooms split until every client has reloaded. Its operator sees who is in each call and how much they send, not the video itself. |

## Who you are trusting

Adding a server hands somebody a role in the instance. The two roles are not
remotely equal, and for this app the difference matters more than the setup.

**A TURN operator sees metadata, not content.** Relayed media stays encrypted
end to end (DTLS-SRTP between the peers), so they cannot watch or listen. They
see the IP address and connection timing of every user on every peer connection,
not only those that relay, because clients offer all TURN URLs to ICE on every
connection regardless of whether relaying is eventually used. They also see the
endpoint addresses for any traffic they relay.

Their server is also an **open relay**, and that is your doing rather than
theirs: the instance's own `/turn-credentials` endpoint hands 2 hour reusable
credentials to anyone who asks (a request with no Origin header at all is
deliberately allowed, so a plain `curl` gets one), and those credentials work
on every TURN server in `TURN_URLS`. Anyone who wants one can relay traffic to
any host on the internet through the volunteer's machine, so DDoS reflection,
spam and scanning are attributed to their IP address, not yours. Browsers never
use TCP relaying, so `--no-tcp-relay` is set and only UDP is exposed. The relay
hands one address at most seven live credentials (25 per IPv6 /48), all of them
carrying one of the same seven ids (25 for a /48); `--user-quota` caps the
allocations under each id whatever the credential's expiry, and
`--total-quota` (900) is the pool for everyone. coturn checks a credential's
expiry only when an allocation is made, and keeps an allocation that is
refreshed past it, which is why the ids are fixed: one address holds at most
seven times `--user-quota` allocations - 84 by default, and an IPv6 /48 300 -
however long it keeps at it. Filling the pool takes about eleven addresses at
once instead of one address a minute: harder, not impossible, and a server
holding the same secret can be filled the same way. People sharing an address
share the limit too: once it is busy, every browser behind it is handed the
same newest credential, so together they have one `--user-quota` for new
connections. Size both for a machine you do not own, keeping the pool ten
times what one address can hold. None of this is specific to a satellite: the
main instance has exactly the same shape.

They also hold `TURN_SECRET`, which is the entire authentication system: with
it they can mint valid credentials for **every** TURN server on the instance,
including yours. There is one secret, so handing it over is handing over the
right to use all of them.

**An SFU operator sees call metadata, not the video.** Camera, screen share and
screen-share audio are end-to-end encrypted in the browser with a key only the
people in the room hold, so the SFU forwards frames it cannot see or hear (see
[docs/design/video-e2ee.md](../docs/design/video-e2ee.md)). What whoever runs
one does see, for every room placed on their server: who is in each call, from
which address, when and for how long, and how much each person sends (frame
sizes and timing). They can also drop, delay or freeze a stream. Rooms are
placed by hashing the room code, so neither you nor the participants choose
which conversations land there, and nothing in the UI says which server is in
use. Their logs carry each room's SFU id, which is derived from the room's
secret and cannot be used to join the room or read it.

The SFU is **open to the internet**, but it does not let strangers into a
room: a join must carry a signature that only someone holding the room's
secret can make, and video is encrypted on top of that. That is true of the
main instance too, but each satellite is another door.

Text and DMs never touch either kind of server. Voice and file transfer are
peer to peer and normally do not either, but when a direct path cannot be
formed - mobile carriers and strict NATs, which is the whole reason TURN
exists - they are relayed through TURN, encrypted, with the operator seeing the
endpoints and volumes but not the content.

So: a TURN server is a reasonable thing to accept from someone you trust to
run a machine, and so is an SFU, as long as you are comfortable with them
seeing who is in which call, when, and how much each person sends. One case goes further: an SFU
operator who is also a member of a room can forge another member's video in
it, because every member can derive every sender's key.

**Web Push adds a third party too, and it is on by default** (`PUSH_ENABLED`).
A phone with the app closed is only reachable through its push vendor - Google,
Mozilla or Apple - so a device that opts in hands the relay a push endpoint at
that vendor, which the relay stores under the same mailbox id it already knows
(SHA-256 of the recipient's did). That endpoint is a stable per-device
identifier held by the vendor: while the subscription lives it links the device
to the identity, and the vendor sees the timing of every wake-up. What the
relay sends through it is the whole disclosure - `{"t":"mail"}`, meaning "check
your box", with no sender, no room, no count and no content, at most one per
mailbox per minute and one per device until that device has collected (or an
hour has passed) - and everything real stays sealed in the blob the device
collects once it is awake. Deposits are anonymous, so the relay cannot tell a
contact's DM from a stranger's message request or junk: any of them can still
make a closed app ring once, but no longer every minute. Subscribing is per device and opt-in in the app,
unsubscribing deletes the endpoint, and `PUSH_ENABLED=0` removes the surface
entirely, at the cost of offline DMs never reaching a closed phone until the
user opens it.

The relay holds subscriptions for at most 65,536 identities. dids are free to
make, so one address (an IPv4 address or IPv6 /56, and four times that per
/48) may hold a sixty-fourth of them, and a full store drops the identity whose
devices subscribed longest ago rather than refusing new ones. Every unlock of
the app subscribes again, so that is the identity least in use, and it is back
the next time one of its devices opens the app.

## Add a TURN server

Best value per unit of effort, and the one a friend can host: a stock
container and a secret, with no checkout of this repository.

1. On the new server, take [turn-satellite/](turn-satellite/) (two files):

   ```sh
   cp .env.example .env
   # PUBLIC_IP        this server's public address
   # PUBLIC_HOSTNAME  a DNS name pointing at it (DNS-only, not behind a CDN)
   # TURN_SECRET      the SAME value as the main instance
   docker compose up -d
   ```

   All three are required and compose refuses to start without them. The two
   machines also need clocks agreeing to within the credential's 2 hour
   lifetime, since the username IS an expiry timestamp.

2. Open `3478/udp`, `3478/tcp` and the relay range (`49152-50151/udp` by
   default). Add `5349/tcp` if you enable TLS.

   Keep the TURN server's public IP out of `--denied-peer-ip`. When both
   people need TURN, their relay candidates can share that IP: denying it
   rejects CreatePermission with 403 even though allocations succeed, and
   file transfers stay at 0%. Private, loopback and multicast destinations
   remain denied. An allocation-only health check cannot detect this;
   verify a relay-to-relay data transfer after changing the configuration.

3. On the main instance, list **every** TURN server in `TURN_URLS`, including
   the instance's own, and redeploy the relay:

   ```sh
   TURN_URLS=turn:relay.example.com:3478?transport=udp,turn:relay.example.com:3478?transport=tcp,turn:turn-us.example.com:3478?transport=udp,turn:turn-us.example.com:3478?transport=tcp
   ```

   `TURN_URLS` **replaces** the built-in default rather than adding to it, so
   leaving your own server out silently sends all relayed media through the
   satellite. Only the relay restarts; no frontend rebuild, because the list
   is served at runtime by `/turn-credentials`.

   With TLS enabled, append the `turns:` URL too - a listener nobody is told
   about serves nobody:

   ```
   turns:turn-us.example.com:5349?transport=tcp
   ```

The secret is all that is shared; the two machines never talk to each other.
Every URL in the list costs an allocation attempt on every peer connection, so
remove entries that stop answering rather than leaving them to time out.

**The hostname must be DNS-only.** TURN is UDP and raw TCP, which CDN proxies
do not forward, so a proxied hostname is a TURN server nobody can reach.

## Add an SFU

1. Set `{"userland-proxy": false}` in `/etc/docker/daemon.json` and restart
   docker. The media range is published as individual port mappings, and
   docker's default userland proxy spawns a process per port per protocol -
   measured at 2000 processes and 8.4 GB of RAM for the default range, which
   will OOM a small VPS. With the flag off it is pure iptables DNAT.

2. Clone this repository and use [sfu-satellite/](sfu-satellite/):

   ```sh
   cd deploy/sfu-satellite
   cp .env.example .env
   # PUBLIC_IP            this server's public address
   # SFU_HOSTNAME         a DNS name pointing at it
   # SFU_ALLOWED_ORIGINS  the main instance's app origin, https://<DOMAIN>
   docker compose up -d
   ```

   Caddy gets its own certificate, so it needs `80` and `443` open, plus the
   media range (`61000-61499` udp and tcp by default).

3. On the main instance, list every SFU and **restart the frontend**:

   ```sh
   VITE_SFU_URLS=wss://awful.example.com/sfu,wss://sfu-us.example.com/sfu
   ```

   ```sh
   docker compose up -d frontend
   ```

   This used to be compiled into the bundle and need a rebuild. It is served
   as `/config.json` now, written from the container's environment at start,
   so a restart is enough - and the variable has to reach the container as
   environment, not as a build arg.

### Changing the list splits rooms until clients reload

This is the one operational trap. Placement is computed from the list the
client has, and a client reads that list only as it starts (a launch begins
with the copy the last one kept and takes the served list a moment later, as
soon as its read of `/config.json` lands). So a session open across the change
places rooms using the old list while a freshly loaded one uses the new list,
and two people in the same room can land on different SFUs.
Chat and presence are unaffected (they go through the relay), so it shows up
as "video is broken for some people", not as a deploy problem.

A plain page reload is enough to pick up the new list - it no longer waits on
a service worker update prompt, because nothing about the list is in the
bundle. Still, change it when the instance is quiet, and leave a removed SFU
running until you are confident every client has reloaded.

The relay's address (`VITE_RELAY_MULTIADDR`, which changes when the relay
moves or gets a new key) is read the same way, and a session keeps the relay
it connected to. A launch gives its read of `/config.json` up to a second
before it connects, so it normally dials the new address; on a slower link it
dials the one in the copy it kept and moves over only if that one does not
answer. While the old relay is still up, those sessions stay on it, apart
from everyone else, until they reload.

### What this does and does not do

It places rooms; it does not balance load. A room lives entirely on one SFU
because there is no router cascading between instances, so the server a room
lands on is the server all its participants use, and a room is only as fast as
that one server. The useful arrangement is one SFU near each cluster of users,
not several in one city.

Placement is a hash of the room code, so every participant with the same list
resolves the same server offline, with no coordinator and no extra round trip.
It is rendezvous hashing, so adding a server moves only its own share of rooms
rather than reshuffling everything, and a call already in progress is never
moved - the URL is resolved once, at join.

An instance with `VITE_SFU_URLS` unset keeps using `/sfu` on its own origin
exactly as before.

### Capacity

The media port range is the ceiling, not `SFU_MAX_ROOMS` (which counts rooms).
mediasoup keeps separate UDP and TCP port pools, so an N-port range allows N
transports, and a participant in a call holds two of them - send and recv.
The default 500-port range is therefore about **250 concurrent participants**.
Widen the range and raise `SFU_MAX_ROOMS` together, or neither.

Keep the range above 60999. Docker binds every port in it at container start
and a single port already in use aborts the whole container, so a range inside
Linux's ephemeral window (32768-60999) makes the SFU fail to start at random,
typically after a reboot.

## Relay capacity

There is one relay, so size it rather than multiply it. `RELAY_MAX_CONNS`
(default 2048) is how many libp2p connections it holds at once - one per open
tab, and a second one while device sync runs - and every other ceiling is
counted from it: as many circuit-relay reservations, four times as many
relayed circuits (a circuit stays up for the life of both tabs, one per pair
of online room members, so a fully online 50-member room is 1,225 of them),
and the libp2p resource manager's stream and memory accounting to match. Past it a new
connection is refused at accept and the client retries; a tab that already
holds its rendezvous stream is protected and is never dropped to make room.

Real memory is what to size against: about 150 KB per connected tab and 30 KB
per circuit, so roughly 550 MB with every connection and circuit in use at the
default. `RELAY_GOMEMLIMIT` (default `768MiB`) is the Go runtime's soft limit
for it: near the limit the garbage collector works harder instead of letting
the heap grow to twice what is live, but nothing is refused, so it is a
backstop, not a ceiling. On a small box lower `RELAY_MAX_CONNS` first, then
`RELAY_GOMEMLIMIT` with it, keeping the limit above what the connections need;
a container memory limit on top turns running out into a restart of the relay,
which drops every tab at once. The relay prints both values at boot.

`RELAY_GOMEMLIMIT` goes to the Go runtime as it is, and the runtime takes only
its own units: a whole number of `MiB` or `GiB`, such as `768MiB` or `1GiB`
(or plain bytes). `1G`, `768MB`, `512m` or `1.5GiB` do not mean roughly the
same - they stop the relay at boot with "malformed GOMEMLIMIT", and it does not
come back until the value is fixed.

## What cannot be multiplied yet

The **relay** is single. It holds the rendezvous registry (who is in which
room) and the offline mailbox in its own storage, so two relays would be two
disjoint worlds: peers registered on one would never discover peers on the
other, and mail left with one would never reach a client polling the other.
Federating it needs cross-relay peer exchange and a home relay per mailbox,
which is a design change rather than a config one.

**Do not set `deploy.replicas` on the relay service.** Nothing in the
compose or the relay's own code stops it, but the registry and mailbox
above live in this ONE process's memory and on its ONE volume. A second
replica would load the same `relay.key` from that shared volume and
announce the same PeerID, while holding a completely separate, empty
registry - so half of every room's members would land on one replica and
half on the other, and each half would never see the other half in its
`PEERS` reply. The relay logs a warning naming this constraint at boot,
next to its PeerID, but there is no code check that refuses a second
replica outright.

**`TRUSTED_PROXY_CIDRS` names the proxy.** The relay believes
`X-Forwarded-For` only from what this lists, and trusts nothing when it is
empty. It used to trust the whole private address space by default, which on
this compose shape let any other container on `dokploy-network` forge the
header and pick its own bucket for every per-IP limit the relay has
(`/turn-credentials`, `/invite`, `/mailbox`, `/push`, `/og`, `/plugin-proxy`,
`/plugin-stream`, `/telemetry`). The dokploy compose now defaults it to
`dokploy-traefik`, the name of Dokploy's Traefik container, and the
standalone `docker-compose.yml` to `traefik`, its own proxy service; the relay
re-resolves either every 30 seconds so a recreated Traefik is followed rather
than turned into "the client". If your proxy has another name, set it; the relay
logs what the name resolved to at boot, and says so loudly when it resolves
to nothing, because every user then shares one rate-limit bucket.

**The libp2p side cannot see client addresses.** Traefik routes
`relay.<domain>` as HTTP, so the WebSocket that carries every browser's
libp2p connection reaches the relay from Traefik's address, and libp2p reads
no `X-Forwarded-For`. The relay's per-address limits there - 64 connections
and 32 circuit-relay reservations per IPv4 address or IPv6 /64 (four times
that per /48), a connection rate, and the per-source rendezvous budgets -
therefore apply only to connections that arrive from a public address. A
proxy's address (anything private, loopback or CGNAT, or a CIDR listed in
`TRUSTED_PROXY_CIDRS`) is held to the global ceilings alone, because a
per-address cap on it would be a cap on every user at once. On this compose
shape that means those per-address limits are inactive: bringing them into
effect needs the client's address carried to the relay's libp2p listener,
which takes PROXY protocol on a Traefik TCP router plus PROXY protocol
support in the relay's listener (it has none today), or the listener
exposed directly without Traefik in front. So the compose caps each client
at Traefik instead, on the router that carries the WebSocket:
`RELAY_CONNS_PER_IP` (64) connections at once and `RELAY_DIALS_PER_MINUTE`
(60, burst `RELAY_DIALS_BURST` 64) new ones. Without that, one machine could
hold every one of `RELAY_MAX_CONNS` and keep every other browser out. Both
key on the address Traefik sees, so behind a CDN or another proxy in front of
Traefik they would put every user in one bucket: set the middleware's
`ipstrategy.depth` to that proxy's hop count.

An IPv6 client is counted by its /64 (`sourcecriterion.ipstrategy.ipv6subnet=64`
on both middlewares), so one machine cannot rotate addresses past the caps.
That option needs Traefik 3.2 or newer (`docker exec dokploy-traefik traefik
version`). On older Traefik, remove the two `ipv6subnet` labels before
deploying: it rejects the option, and a label that fails to parse drops every
router on the relay container. IPv6 clients are then counted by their full
address. Traefik has no /48 aggregate either way. Also check how IPv6 reaches Traefik: through
Docker's userland proxy on an IPv4-only network, every IPv6 client arrives
from the bridge gateway and they would all share one bucket.

**Plugin secrets are bound, one binding per name.** A
`PLUGIN_PROXY_SECRETS` entry is `NAME@host?param=value`, for example
`STEAM@api.steampowered.com?key=your-steam-api-key`: the relay substitutes
`{{secret:NAME}}` only as the whole value of that query parameter, and only
on that host. A path prefix is optional hardening -
`NAME@host/path/prefix?param=value` - for a host that also serves an endpoint
which echoes its query back. A NAME holds a single binding - a later entry
with the same NAME replaces the earlier one - so a plugin that calls several
path prefixes on its host with the same key should leave the path out. The
older `NAME@host=value` and `NAME=value` forms are no longer substituted; the
relay names any it finds at boot, and the plugins using them report "not
configured" until they are rewritten.
