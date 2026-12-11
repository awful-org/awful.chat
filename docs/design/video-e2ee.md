# End-to-end encrypted video

Status: built and merged 2026-12-03 (#191). Always on, no setting. What is
left is under Status below.

## Goal

The video server (SFU) forwards cameras, screen shares and screen-share audio
without being able to see or hear them. Today each browser encrypts to the
server with DTLS-SRTP, and the server holds the media decrypted.

After this change, whoever runs the video server, or breaks into it, gets
ciphertext. The same holds for anyone who records the traffic and later breaks
DTLS.

## Scope

In scope: everything that goes through the SFU.

| Stream | Path today | After |
|---|---|---|
| Camera (VP8, three sizes) | SFU | Encrypted per frame |
| Screen share video | SFU | Encrypted per frame |
| Screen share audio (Opus) | SFU | Encrypted per frame |
| Voice | Direct between browsers | Unchanged |

Voice is out of scope. It never reaches the SFU and is already end-to-end
encrypted by DTLS-SRTP between the two browsers.

Not a goal: forward secrecy. The media key comes from the room secret, like
every other room key. Someone who holds the room secret and a recording can
decrypt the recording.

## What the SFU can still do

- See who is in which SFU room, when, from which address, and how much they
  send. It needs this to route.
- Drop, delay or freeze a stream.
- See frame sizes and timing, and whether a frame is a keyframe.

What it can no longer do: read a frame, alter a frame, pass one person's
frames off as another's, or replay recorded frames as live.

One limit stays: any member of the room can derive every sender's media key,
because the keys are symmetric and come from the room secret. A room member
who also controls the SFU could forge another member's video. Closing that
needs per-sender signatures on frames and is not planned.

## How it works

Browsers expose each encoded frame to a worker before it is packetised, and
again on the receiver before it is decoded ("encoded transforms"). The worker
encrypts or decrypts the frame there. The SFU needs no change: it forwards RTP
as it does now.

### Keys

1. `deriveRoomKeys` (`room-security/keys.ts`) gains a fifth purpose, `media`,
   giving a 32-byte media root for the room. DMs and quick calls get one the
   same way, since both already have a room secret.
2. Each time a sender starts a stream it picks a random 16-byte **epoch**
   for it.
3. Each stream gets its own AES-256-GCM key:
   `HKDF-SHA256(media root, info = JSON ["awful/media/v1", voiceChannel, senderPeerId, kind, epoch])`
   where `kind` is `camera`, `screen` or `screen-audio`, and `senderPeerId` is
   the peer id the SFU reports for the producer.
4. Keys are imported into WebCrypto as non-extractable, inside the worker.

Binding the sender and the kind into the key is what stops the SFU from
swapping streams: a frame decrypts only under the key of the sender and kind
the receiver expects.

The media root is looked up from the room's keys at every derivation, never
held by reference. `leaveRoom` zero-fills key arrays in place
(`libp2p/transport.ts`), and a key derived from 32 zero bytes is one the SFU
can compute. If the room's keys are gone, derivation fails and nothing is
sent. The new field joins both wipe lists (`keys.ts`, `transport.ts`).

### Epochs

Without an epoch a stream's key would be the same in every call, forever: the
room secret and the device's peer id never change. The SFU could record a
camera on Monday and play it to the room on Tuesday as live, and every frame
would authenticate.

- The sender announces, per kind, either its current epoch or "off". The
  announcement goes over the room's own encrypted channel, where
  `CallPresence` already travels, not through the SFU.
- A receiver decrypts a stream only under the epoch its sender currently
  announces. A kind announced "off", or not announced, is not consumed.
- The sender announces the epoch before it produces. The receiver already
  holds a producer until presence admits its peer (`mediasoup.ts`, the
  `admitsCallPeer` check); it holds it for the epoch the same way.
- An epoch is retired only when its sender announces a different one or
  "off". A peer that drops off the call roster for a moment (a network blip)
  keeps its epoch, so its video decrypts again as soon as it is back.
- Next to each epoch the sender announces its frame counter (`media.c`),
  refreshed with the presence heartbeat. The number may lag the real counter
  but never leads it. A receiver that starts decrypting a stream refuses
  counters below it, so someone joining late cannot be fed the start of the
  stream as live.
- Announcements are ordered (`media.n`): the number goes up whenever the
  epochs a sender announces change. Presence travels by gossip and by direct
  streams, so an older frame can arrive after a newer one; a receiver keeps
  the one with the higher number, and an older one retires nothing. A frame
  without it (an older build) is taken in arrival order.

### Frame format

```
[ clear header ][ ciphertext ][ tag 16 ][ nonce 12 ][ version 1 ][ magic 4 ]
```

- **Clear header:** the SFU and the browser's own depacketiser read the start
  of a VP8 frame to find keyframes and picture size. These bytes stay
  unencrypted: 10 for a VP8 keyframe, 3 for a VP8 delta frame. They are
  covered by the authentication tag (as AAD), so they cannot be altered.
- **Screen-share audio:** no clear bytes; the whole Opus frame is sealed. The
  sender puts two bytes, `FB 00`, in front of the sealed frame, and the
  receiver strips them before opening. They form an Opus packet that
  RFC 6716 forbids (a code 3 packet with zero frames), so a client without
  the feature plays silence. Without them it played the ciphertext as loud
  noise.
- **Nonce:** 8 random bytes, then a 4-byte frame counter. The worker
  generates the random bytes itself, once per send key, and every simulcast
  layer of a stream shares that one counter. The bytes are never passed in
  or carried over to a new key: reused bytes with a restarted counter would
  repeat a nonce. The sender starts a new epoch
  before the counter wraps.
- **Version:** `0x01`.
- **Magic:** 4 fixed bytes that mark a sealed frame. A frame without them is
  dropped before any decryption is tried.
- Version and magic are covered by the tag as well.
- **Cost:** 33 bytes per frame.

Nothing about the encryption goes through SFU signalling.

### Receiver rules

- A frame that fails authentication is dropped, never shown.
- Replay window: the worker keeps, per sender, kind and epoch, the highest
  counter seen and a sliding window of about 1024 below it, as SRTP does. A
  counter already seen, or older than the window, is dropped. The window
  moves only after a tag verifies. A strict "must increase" rule would drop
  real frames: after a retransmission a later frame can reach the transform
  before an earlier one.
- The first frame that authenticates fixes the nonce's random bytes for that
  epoch, and counters below the announced floor (see Epochs) are refused.
- That state lives for the whole call, not per consumer, so the SFU cannot
  reset it by closing and re-announcing a producer.
- After a run of failed frames on a tile, the tile shows "Can't decrypt this
  video" instead of a frozen picture. The trigger is a count of frames, not a
  timer.

### Sender rules

- The transform is attached in mediasoup-client's `onRtpSender` hook, before
  the first frame exists. On the older Chrome API the transport is created
  with `encodedInsertableStreams: true`, which holds frames until the
  transform is connected.
- A transform is attached when the receiver or sender is created, never
  later. Chromium ignores a transform assigned after frames have started to
  flow.
- Fail closed: if the worker is gone or the key is missing, frames are
  dropped. Plaintext is never sent in its place.
- If the worker dies under a live producer, the sender is told and the stream
  is republished with a new worker and a new epoch. Otherwise the sender's
  screen would say the camera is on while nobody receives it.
- A browser with neither transform API cannot publish and
  cannot receive. It says so instead of failing silently.
- The codec is pinned to VP8 with the `codec` option of `produce()`. Today
  nothing pins it and VP8 wins because the SFU lists it first. H.264 is not
  supported encrypted: its packetiser parses the frame, which breaks on
  ciphertext.

## DM secret upgrade during a call

A DM that upgrades from the classical secret to the post-quantum one rebinds
to a new room secret and leaves the old room. The SFU room and the media root
both change. When that happens during a call, both sides do a full SFU leave
and join under the new keys. The client checks for this on every rekey
(`_rejoinCallIfRekeyed`).

## Rollout

One release, no switch. Decided 2026-12-03, replacing the two-release plan.

Every client encrypts everything it sends through the SFU and drops
anything that does not decrypt. There is no build-time or runtime setting
that turns this off, and no mode that sends or shows plaintext: an instance
cannot be hosted with video encryption disabled.

Who breaks until they reload: a client on the previous build. It sees no
video from updated clients (and hears silence, not noise, from their screen
shares), and its own video is dropped by them. An open tab looks for a new
build once an hour (`pwa-update.ts`) or on navigation, and the update popup
asks for the reload.

Telling people what is wrong: each client puts its media-encryption version
in `CallPresence`. This is for the UI only and never decides whether to
encrypt. A client shows "Needs to update" on the tile of a peer that
announces no version, instead of "Can't decrypt this video", which would
look like an attack.

Per-call negotiation (encrypt only when everyone supports it) was considered
and rejected: one old or modified client could switch encryption off for the
whole call.

## Status (2026-12-03)

Built, including the notice text in `QuirksNotice.svelte`. Left:

- A check on a real iPhone and on Safari.
- Remove H.264 from the SFU's codec list. This is tidying, not a control:
  the SFU is the party being defended against, and the client's VP8 pin and
  fail-closed receive are what protect.
- Done 2026-12-03: `docs/spec.md`, the README and the landing page: say
  that video is end-to-end encrypted, and state the limits listed above.

Checked in Chromium and Firefox on the local stack: camera with the SFU
switching sizes, screen share with audio, Chrome's older API, a client
holding the room key but no stream key (0 frames decoded), late joiners,
camera off and on, rejoin, worker crash, 5%, 15% and 30% packet loss (the
same as unencrypted, within the spread between runs), and 20-second outages
of signalling, media and relay (video returns by itself).

Not checked: Safari and iOS (Playwright's WebKit has neither transform API),
more than two senders, DM calls and voice channel moves in a browser.

## Decisions

1. **Rollout:** hard cutover in one release, always on, no switch. Decided
   2026-12-03.

## Risks

| Risk | Handling |
|---|---|
| iOS Safari behaves differently from desktop browsers | Not checked yet; needs a real iPhone |
| CPU on low-end phones | No measurable cost on a desktop; not measured on a phone |
| Clients on the previous build | The update popup; "Needs to update" on the tile |
| Worker crash mid-call | Fail closed on send; tile state on receive; rebuild the worker on the next produce or consume |
