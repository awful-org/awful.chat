package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	libp2p "github.com/libp2p/go-libp2p"
	"github.com/libp2p/go-libp2p/core/crypto"
	"github.com/libp2p/go-libp2p/core/host"
	"github.com/libp2p/go-libp2p/core/network"
	"github.com/libp2p/go-libp2p/core/peer"
	"github.com/libp2p/go-libp2p/core/protocol"
	rcmgr "github.com/libp2p/go-libp2p/p2p/host/resource-manager"
	"github.com/libp2p/go-libp2p/p2p/muxer/yamux"
	"github.com/libp2p/go-libp2p/p2p/net/connmgr"
	circuitproto "github.com/libp2p/go-libp2p/p2p/protocol/circuitv2/proto"
	relayv2 "github.com/libp2p/go-libp2p/p2p/protocol/circuitv2/relay"
	"github.com/libp2p/go-libp2p/p2p/security/noise"
	libp2ptls "github.com/libp2p/go-libp2p/p2p/security/tls"
	"github.com/libp2p/go-libp2p/p2p/transport/websocket"
	"github.com/libp2p/go-libp2p/x/rate"
	manet "github.com/multiformats/go-multiaddr/net"
)

// Coordinated v2 cutover: no v1 handler or protocol fallback. Legacy clients
// must update before they can register room discovery on this relay.
const RendezvousProtocol = "/awful/rendezvous/2.0.0"

type clientMsg struct {
	Type string `json:"type"` // REGISTER | UNREGISTER | PING
	Room string `json:"room"`
}

type serverMsg struct {
	Type  string   `json:"type"` // PEERS | PEER_JOINED | PEER_LEFT | REGISTER_FAILED | PONG
	Room  string   `json:"room"`
	Peers []string `json:"peers"`
	Peer  string   `json:"peer,omitempty"` // PEER_JOINED | PEER_LEFT
}

// rvStream is the slice of network.Stream the registry needs - an
// interface so tests can stub it without a real libp2p stream.
type rvStream interface {
	io.Writer
	SetWriteDeadline(time.Time) error
	Reset() error
}

const (
	// How long one write may take to reach one peer before its stream is
	// treated as dead. Only that peer's own writer goroutine ever waits this
	// long, so nobody else's work is queued behind it.
	streamWriteTimeout = 5 * time.Second
	// Outbox bounds per stream, in frames and in bytes, whichever comes
	// first. A reconnecting peer re-REGISTERs every room it is in at once,
	// and everyone else's reconnect lands PEER_JOINED frames on it in the
	// same instant, so the queue has to absorb a burst; a peer still this
	// far behind is not reading its stream at all and gets dropped. It was a
	// 256-frame channel, which a peer's own reconnect with a few hundred
	// rooms could fill before its writer goroutine was even scheduled - on a
	// one-core box every time - and the dropped tab's PEER_LEFT and
	// PEER_JOINED two seconds later filled other tabs' outboxes in turn,
	// which is how a relay restart became a minute of tabs evicting each
	// other. A stream that really stops reading is caught by the write
	// deadline above anyway; these bound the memory it holds meanwhile.
	sendQueueDepth = 4096
	sendQueueBytes = 512 << 10
	// The writer sends everything queued in writes of up to this many bytes,
	// with the frames back to back exactly as they would have been sent one
	// at a time (the client reads any number of frames from one chunk). One
	// write per frame was one yamux frame and one syscall per frame, most of
	// the relay's CPU during a reconnect burst. Twice the largest frame, so
	// a full PEERS frame always fits with others; small enough that the
	// client's per-chunk buffer copies stay cheap.
	writeBatchBytes = 2 * maxMsgLen
	// maxMsgLen bounds one rendezvous frame, in both directions. readLoop
	// resets the stream when a peer's declared length goes over it. sendTo
	// refuses to build an outbound frame that goes over it too. The client
	// aborts any inbound frame over its own MAX_RENDEZVOUS_FRAME_BYTES
	// (16 KiB, libp2p/transport.ts), well above this number. Holding the
	// relay's own OUTPUT to the same cap it enforces on INPUT stops the
	// relay from ever tripping that client guard - see maxPeersPerFrame
	// below, and relay-audit.md finding 2.
	maxMsgLen = 8192
	// maxPeersPerFrame bounds how many peerIds one PEERS frame carries.
	// Without it, register's reply grew with the room, with no limit at
	// all. A room past about 297 peerIds (52-character Ed25519 ids) built a
	// frame over maxMsgLen. The client aborted its stream over that
	// oversized frame, then re-REGISTERed everything on its 2-second
	// reconnect timer, which produced the same oversized reply again: a
	// permanent loop that took every one of the victim's OTHER rooms down
	// with it, because one stream carries all of them. 128 keeps the
	// relay's own reply inside maxMsgLen with room to spare: the fixed
	// envelope is about 37 bytes plus up to maxRoomIDLen (128) for the room
	// id, and each peerId costs about 55 bytes JSON-encoded, so
	// 37 + 128 + 128*55 = 7205 bytes.
	maxPeersPerFrame = 128
	// Room ids the app produces are at most 43 bytes ("dm-" plus 40 hex);
	// created codes are 6. Anything past this is not a room, it is a payload.
	maxRoomIDLen = 128
	// A peer re-joins every saved room and every phonebook DM when it
	// connects, which can be hundreds. Past this ceiling a single PEER is
	// only growing the registry, which nothing else bounds: the connection
	// manager counts connections, not rooms. This cap sums len(c.rooms)
	// over EVERY stream a peerId holds (registry.roomsHeldByPeer), not one
	// stream's own count. Checking one stream let a single peerId hold
	// maxStreamsPerPeer separate 1024-room budgets at once - see
	// maxTotalRegistrations below, and relay-audit.md finding 4.
	maxRoomsPerPeer = 1024
	// Registrations the whole registry will hold, across every stream of
	// every peer. maxRoomsPerPeer now bounds one PEER's footprint, no
	// matter how many streams (tabs) it holds. Reaching this ceiling now
	// takes about 200 distinct peerIds, not the 7 it took while the room
	// cap counted each stream on its own (32 streams x 1024 rooms = 32768
	// registrations for one identity). Measured at ~451 bytes of heap per
	// registration, so this ceiling is ~90 MB: far past what a real
	// instance needs, and far short of what it takes to OOM the box the
	// relay shares with everything else. The resource manager cannot see
	// this growth - its memory budget covers streams and buffers, not our
	// maps.
	maxTotalRegistrations = 200_000
	// Rendezvous streams one peerId may hold at once. Several are normal - two
	// tabs of the app share a peerId because the libp2p key lives in
	// localStorage - and none of them may evict another, so this exists only to
	// keep the per-peer registry footprint bounded, which is what the old
	// one-client-per-peerId map used to do.
	maxStreamsPerPeer = 32
	// Log lines a single rendezvous stream may cost the relay. Enough to
	// diagnose a genuinely confused client, few enough that a peer spraying
	// junk frames cannot write the disk full.
	maxStreamLogLines = 8
	// Join and leave lines one rendezvous stream may write per
	// membershipLogWindow. REGISTER and UNREGISTER are well-formed 40-byte
	// frames that a peer can send at line rate, so a line each with no budget
	// was the same disk-fill maxStreamLogLines exists to stop. This budget is
	// far larger because those lines are the ones with operational value - a
	// peer re-joins every saved room and every phonebook DM the moment it
	// connects, and an operator wants to see that burst - and it refills, so a
	// stream that does trip it goes quiet for a window rather than for good.
	maxMembershipLogLines = 256
	membershipLogWindow   = time.Minute
	// Stream and connection lifecycle lines the whole relay may write per
	// lifecycleLogWindow. Opening a rendezvous stream, being refused one and
	// closing one each wrote a line with no budget at all, so a single
	// connection cycling open/write/close sustained ~3,900 cycles per second -
	// 3 lines each, ~1.7 MB/s, ~144 GB/day - which is exactly the disk-fill
	// maxStreamLogLines exists to stop, routed around. This budget is GLOBAL
	// rather than per-peer on purpose: a per-peerId map would be keyed by a
	// value the attacker chooses, so the bookkeeping meant to bound memory
	// would itself be unbounded. A real instance sees a handful of these a
	// minute, and the budget refills, so tripping it costs visibility for one
	// window and nothing else.
	maxLifecycleLogLines = 512
	lifecycleLogWindow   = time.Minute
	// Membership changes one rendezvous stream may make per
	// membershipOpWindow. REGISTER/UNREGISTER are 40-byte frames a peer can
	// send at line rate, and each one fans a PEER_JOINED or PEER_LEFT out to
	// every other stream in the room - so flapping one shared room filled a
	// victim's 256-frame outbox in ~130 messages, and a full outbox drops the
	// victim from EVERY room it holds, not just the poisoned one. Well past
	// This MUST stay comfortably above maxRoomsPerPeer: a reconnecting peer
	// re-registers every saved room and every phonebook DM in one burst, so a
	// budget at or below the room cap would throttle the ordinary case and
	// silently leave a client out of its own rooms. 2x the cap leaves room for
	// that burst plus normal churn while still cutting the flap rate by two
	// orders of magnitude (34/s, against the ~4,000/s the attack needs).
	maxMembershipOps   = 2 * maxRoomsPerPeer
	membershipOpWindow = time.Minute
	// registry.register is the only oracle a room-code guesser has: an empty
	// PEERS reply means the room it guessed is empty, a populated one means
	// it hit a real room. A current code is 13 Crockford base32 characters,
	// 65 bits, but the legacy 3-byte codes are still valid and still in
	// people's bookmarks, so the space actually worth guessing is 2^24. That
	// is what makes this oracle worth denying, without refusing REGISTER
	// outright - a legitimate reconnect re-registers every saved room too,
	// and most of them have nobody else online.
	//
	// maxEmptyRegisters bounds REGISTERs into a room with no OTHER member at
	// registration time, per PEER, per emptyRegisterWindow; a REGISTER into
	// a populated room costs nothing against it. The budget lives in the
	// registry keyed by peerId, not on connectedClient: per STREAM, one peer
	// got maxStreamsPerPeer separate budgets, and could mint a fresh one at
	// will by closing a stream and opening another, so the 128/min this is
	// declared to be was really 4,096/min and refillable on demand.
	// Exhausting it drops the REGISTER - no PEERS reply, no join - the same
	// way an exhausted membershipOps drops the op above, rather than
	// resetting the stream: the drop alone already silences the oracle for
	// the rest of the window, so paying the cost of a reconnect on top buys
	// nothing.
	//
	// 128/min/peer x relayMaxConns bounds the system-wide guess rate: 128 x
	// 2048 = 262,144 empty-room REGISTERs/minute at the absolute worst case
	// (one party holding every connection the relay will accept, each
	// saturating its budget, which also shuts everyone else out). That is
	// about an hour's sweep of the legacy 2^24 space and nothing at all
	// against 2^65; from public addresses the per-source budgets below hold
	// it to a quarter of that. A peer only refills early by dropping every
	// stream it holds and reconnecting, which costs a fresh libp2p
	// connection.
	//
	// maxRoomsPerPeer is 1024, so a peer with more than 128 saved EMPTY rooms
	// will exhaust this partway through a reconnect burst and have the rest
	// of that burst silently dropped until the window refills; the budget
	// refills on its own without a reconnect, same as every other budget
	// here. 128 is picked so a realistic user - dozens of rooms, not four
	// figures of them - never gets near it.
	maxEmptyRegisters   = 128
	emptyRegisterWindow = time.Minute

	// Every budget above is keyed by peerId, and a peerId is free: one host
	// minted ~200 of them, created a few junk rooms, and joined those
	// NON-empty rooms from every identity - which cost nothing, since only
	// an empty room was ever charged - until maxTotalRegistrations was
	// reached and every real REGISTER on the instance came back
	// REGISTER_FAILED. Four more bounds close that, each keeping the two
	// legitimate bursts working: a reconnect re-registering up to
	// maxRoomsPerPeer rooms at once, and DM lobbies (up to 64) 70 s later.
	//
	// guaranteedRoomsPerPeer: maxTotalRegistrations is a SOFT ceiling. Past
	// it a peer still gets its first guaranteedRoomsPerPeer rooms, so a
	// filled registry degrades everyone to their first 64 rooms instead of
	// locking every newcomer out. The hard bound is then maxTotalRegistrations
	// + 64 x the peers the relay can hold at once - each needs a libp2p
	// connection, and the resource manager caps those at relayMaxConns - so
	// at most ~131k registrations (~59 MB) past the soft ceiling by default.
	guaranteedRoomsPerPeer = 64
	// maxPeersPerRoom caps DISTINCT peers in one room. A room is a group
	// chat whose members each hold a gossipsub mesh with the others; a
	// browser does not sustain hundreds of those, so 512 is far past any
	// room that works, and it stops one room absorbing an unbounded number
	// of junk identities without costing them a single empty-room charge.
	maxPeersPerRoom = 512
	// maxJoinsPerPeer charges EVERY new membership, populated room or not,
	// against one budget a peer's streams share. An empty room still costs
	// maxEmptyRegisters on top, so it stays the dearer of the two. Twice
	// the room cap: a whole reconnect burst plus its lobbies fits in one
	// window with room to spare.
	maxJoinsPerPeer = 2 * maxRoomsPerPeer
	joinWindow      = time.Minute
	// Per-SOURCE budgets, where the source is the connection's address: an
	// IPv4 address or an IPv6 /64, plus an aggregate for the IPv6 /48 at
	// ipv6AggregateFactor times each. Free peerIds from one host share
	// these. They apply only to connections from a public address. Behind a
	// proxy every browser arrives from the proxy's one address (see
	// isProxyClassAddr), where a per-address budget would be a budget for
	// the whole service, so there the per-peer budgets and the soft ceiling
	// above are what remain. The per-source numbers are several users'
	// worth - a household or an office behind one NAT, all reconnecting
	// after a relay restart - and still a small slice of the registry: one
	// address holds 4% of maxTotalRegistrations.
	maxRoomsPerSource          = 8 * maxRoomsPerPeer
	maxJoinsPerSource          = 8 * maxJoinsPerPeer
	maxEmptyRegistersPerSource = 16 * maxEmptyRegisters
)

// rendezvousIdleTimeout closes a stream that has REGISTERed nothing yet and
// sends nothing for this long. Only an UNREGISTERED stream gets this
// deadline. A registered stream gets rendezvousLivenessTimeout instead, see
// below. A registered stream is already bounded by maxRoomsPerPeer,
// maxStreamsPerPeer and connmgr. This deadline exists for a different
// peer: one that opens up to maxStreamsPerPeer streams and never sends a
// byte, pinning a goroutine and a registry entry that nothing else
// reclaims. A package-level var, not a const, so tests can shrink it.
var rendezvousIdleTimeout = time.Minute

// rendezvousPingInterval is how often a REGISTERED client sends a no-op
// PING frame to prove its app layer is still alive. This number is a
// contract with the client (libp2p/transport.ts). rendezvousLivenessTimeout
// below is sized from it: a healthy, room-quiet tab sends one frame - PING
// included - within this interval, or the relay treats it as dead.
var rendezvousPingInterval = 20 * time.Second

// rendezvousLivenessTimeout closes a REGISTERED stream that has sent
// NOTHING - not even a PING - for this long. Before this existed, a
// registered stream got no deadline at all: the rendezvous protocol
// carried no periodic frame. A stream whose app layer wedged while its
// libp2p node kept answering yamux pings (30-50s apart) stayed advertised
// in every room it held forever - the one disconnect class with no
// detector at all (relay-audit.md finding 5). 3x the ping interval
// tolerates a couple of delayed or dropped pings before the relay declares
// the stream dead, so ordinary jitter never trips it. A package-level var,
// not a const, so tests can shrink it.
var rendezvousLivenessTimeout = 3 * rendezvousPingInterval

// connectedClient is ONE rendezvous stream, not one peer. A peerId can hold
// several at once - the user's other tab - and each one owns only the rooms it
// registered itself.
type connectedClient struct {
	peerId string
	stream rvStream
	rooms  map[string]struct{}
	// Frames go to a per-client writer goroutine instead of being written from
	// the sending peer's goroutine. Writing inline meant one peer that stopped
	// reading its stream stalled every other member of its rooms for the whole
	// write deadline, because go-yamux blocks once the receiver's window fills.
	// The queue is a slice under outMu rather than a buffered channel, so it
	// is bounded in bytes (sendQueueBytes) and costs an idle stream nothing;
	// outReady (capacity 1) wakes the writer.
	outMu         sync.Mutex
	outFrames     [][]byte
	outBytes      int
	outReady      chan struct{}
	done          chan struct{}
	closeOnce     sync.Once
	roomCapLogged bool // guarded by registry.mu; keeps a capped peer from flooding the log
	refusalLogged bool // guarded by registry.mu; the same, for every other refusal
	// The source buckets this stream's connection came from (see
	// maxRoomsPerSource): source is the IPv4 address or IPv6 /64, sourceAgg
	// the IPv6 /48. Both empty for a proxy-class or unknown address, which
	// the per-source budgets do not apply to.
	source, sourceAgg string
	joinLeaveLog      membershipLog // guarded by registry.mu; caps the join/leave lines this stream can write

	// Telemetry-only bookkeeping (relay/telemetry.go), guarded by
	// registry.mu exactly like roomCapLogged and joinLeaveLog above - written
	// by register/unregister, read by relayViewFor. Cheap to maintain
	// unconditionally: none of it changes any wire-visible or logged
	// behavior when TELEMETRY_ENABLED is unset, so the "inert by default"
	// contract holds without gating these increments.
	diagRef            string
	diagOpenedAt       time.Time
	diagRegisters      int
	diagUnregisters    int
	diagCapped         int
	diagOracleSilenced int
}

// newConnectedClient starts the client's writer goroutine. The client must
// later be shut down (shutdown, or the disconnect path) or that goroutine
// stays alive for the life of the process.
func newConnectedClient(peerId string, s rvStream) *connectedClient {
	c := &connectedClient{
		peerId:       peerId,
		stream:       s,
		rooms:        make(map[string]struct{}),
		outReady:     make(chan struct{}, 1),
		done:         make(chan struct{}),
		diagRef:      fmt.Sprintf("s%x", time.Now().UnixNano()),
		diagOpenedAt: time.Now(),
	}
	go c.writeLoop()
	return c
}

// writeLoop owns every write to the stream, so two frames can never
// interleave, and each wake-up writes everything queued by then in as few
// writes as writeBatchBytes allows. The deadline covers one write.
func (c *connectedClient) writeLoop() {
	for {
		select {
		case <-c.outReady:
		case <-c.done:
			return
		}
		c.outMu.Lock()
		frames := c.outFrames
		c.outFrames, c.outBytes = nil, 0
		c.outMu.Unlock()
		for len(frames) > 0 {
			// How many of the queued frames go in this write. A lone frame is
			// written as it is; only a run of them is copied into one buffer,
			// so an idle stream holds no buffer of its own.
			n, size := 1, len(frames[0])
			for n < len(frames) && size+len(frames[n]) <= writeBatchBytes {
				size += len(frames[n])
				n++
			}
			batch := frames[0]
			if n > 1 {
				batch = make([]byte, 0, size)
				for _, f := range frames[:n] {
					batch = append(batch, f...)
				}
			}
			frames = frames[n:]
			c.stream.SetWriteDeadline(time.Now().Add(streamWriteTimeout))
			if _, err := c.stream.Write(batch); err != nil {
				c.shutdown()
				return
			}
		}
	}
}

// enqueue hands a frame to this client's writer, or reports false when the
// outbox is already as far behind as sendQueueDepth and sendQueueBytes allow.
func (c *connectedClient) enqueue(frame []byte) bool {
	c.outMu.Lock()
	if len(c.outFrames) >= sendQueueDepth || c.outBytes+len(frame) > sendQueueBytes {
		c.outMu.Unlock()
		return false
	}
	c.outFrames = append(c.outFrames, frame)
	c.outBytes += len(frame)
	c.outMu.Unlock()
	select {
	case c.outReady <- struct{}{}:
	default: // already signalled; the writer takes everything queued
	}
	return true
}

// shutdown stops the writer goroutine and tears the stream down. Resetting the
// stream is what unblocks the read loop in handleStream, which then runs the
// registry cleanup. Safe to call repeatedly and from any goroutine.
func (c *connectedClient) shutdown() {
	c.closeOnce.Do(func() {
		close(c.done)
		// Reset() can BLOCK indefinitely: go-yamux's sendReset queues the RST
		// onto the session send channel with a NIL deadline, and that channel
		// is backed up for exactly the peer being dropped here - one that
		// stopped draining its stream. shutdown() is called from OTHER peers'
		// read loops (the PEER_JOINED and PEER_LEFT broadcasts), and stalling
		// one of those is precisely the "one dead tab stalls the whole room"
		// failure the writer goroutine was introduced to end. The reset needs
		// to happen, not to happen HERE, so it gets its own goroutine.
		// closeOnce keeps it to exactly one.
		go c.stream.Reset()
	})
}

// validRoom rejects room ids the app can never produce: empty, oversized, or
// carrying control characters. The control-character check is also what stops
// a REGISTER from forging whole entries in the relay log, which is not rotated
// and which prints the room id verbatim.
func validRoom(room string) bool {
	if room == "" || len(room) > maxRoomIDLen {
		return false
	}
	for i := 0; i < len(room); i++ {
		if room[i] < 0x20 || room[i] == 0x7f {
			return false
		}
	}
	return true
}

// logSafe makes a peer-supplied string safe to put in a log line: control
// characters (a newline forges an entire entry) become '.', and the result is
// truncated because nothing rotates or size-caps the relay's logs.
func logSafe(s string) string {
	const maxLogged = 64
	if len(s) > maxLogged {
		s = s[:maxLogged]
	}
	// The string this runs on for every join and leave is a room id that
	// handleStream already put through validRoom, so it has nothing to rewrite:
	// scan first and copy only for input that really does carry something
	// unprintable, instead of paying two allocations per membership change.
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] == 0x7f {
			b := []byte(s)
			for j := i; j < len(b); j++ {
				if b[j] < 0x20 || b[j] == 0x7f {
					b[j] = '.'
				}
			}
			return string(b)
		}
	}
	return s
}

// logBudget caps how many log lines a single connection can make the relay
// write. maxMsgLen has no lower bound and the logs are neither rotated nor
// size-capped, so a peer streaming tiny malformed frames at line rate would
// otherwise earn a line each and fill the disk.
type logBudget struct{ left int }

// allow reports whether one more line may be written, spending the budget.
func (b *logBudget) allow() bool {
	if b.left <= 0 {
		return false
	}
	b.left--
	return true
}

// spent reports that the budget just ran out, so the caller can say once that
// it is going quiet rather than leaving an operator wondering.
func (b *logBudget) spent() bool { return b.left == 0 }

// lifecycleLog is the process-wide budget for stream and connection lifecycle
// lines. It has its own mutex because, unlike membershipLog, it is written
// from paths that do not hold registry.mu.
type lifecycleLog struct {
	mu          sync.Mutex
	left        int
	windowStart time.Time
	quieted     bool
}

var lifecycleLines lifecycleLog

// allow reports whether one more lifecycle line may be written. It says once,
// on the line that spends the budget, that it is going quiet - otherwise an
// operator watching a flood sees it simply stop.
func (l *lifecycleLog) allow(now time.Time) (ok, quiet bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if now.Sub(l.windowStart) >= lifecycleLogWindow {
		l.windowStart = now
		l.left = maxLifecycleLogLines
		l.quieted = false
	}
	if l.left <= 0 {
		// quiet is true exactly once per window, so the caller can say it is
		// going silent rather than leaving an operator watching a flood
		// wonder why the lines stopped.
		quiet := !l.quieted
		l.quieted = true
		return false, quiet
	}
	l.left--
	return true, false
}

// lifecycleLogf writes a lifecycle line if the global budget allows it. Every
// line is emitted with the budget's lock released - log.Printf writes to
// stderr synchronously, straight into docker's logging driver, and holding a
// shared lock across that write is what puts every other logger behind it.
func lifecycleLogf(format string, args ...any) {
	ok, quiet := lifecycleLines.allow(time.Now())
	if ok {
		log.Printf(format, args...)
		return
	}
	if quiet {
		log.Printf("[rv] lifecycle log budget spent, stream open/close lines are dropped for up to %s", lifecycleLogWindow)
	}
}

// opBudget is a refilling allowance for work rather than logging. It is the
// same shape as membershipLog, and carries its own limit and window: they used
// to be hardcoded to maxMembershipOps/membershipOpWindow, so the one other
// user of this type - the empty-register budget, declared at 128/min - was
// silently running at maxMembershipOps (2048) a minute instead. Build one with
// newOpBudget; each budget is touched under exactly one lock (readLoop's own
// goroutine for membership ops, registry.mu for empty registers), so it needs
// none of its own.
type opBudget struct {
	limit       int
	window      time.Duration
	left        int
	windowStart time.Time
	started     bool
}

func newOpBudget(limit int, window time.Duration) *opBudget {
	return &opBudget{limit: limit, window: window}
}

func (o *opBudget) allow(now time.Time) bool {
	if !o.has(now) {
		return false
	}
	o.left--
	return true
}

// has reports whether the budget can spend one more, refilling it first
// when the window has rolled over, without spending it.
func (o *opBudget) has(now time.Time) bool {
	if !o.started || now.Sub(o.windowStart) >= o.window {
		o.started = true
		o.windowStart = now
		o.left = o.limit
	}
	return o.left > 0
}

// allowAll spends one from every budget, or from none: a join the source
// refuses must not still cost the peer's own budget.
func allowAll(now time.Time, budgets ...*opBudget) bool {
	for _, b := range budgets {
		if !b.has(now) {
			return false
		}
	}
	for _, b := range budgets {
		b.left--
	}
	return true
}

// membershipLog is the per-stream budget for the join and leave lines. Those
// frames are well-formed and tiny, so logBudget's one-shot allowance would
// silence a normal peer for the rest of its session; this one refills every
// membershipLogWindow, which bounds the disk a flapping peer can eat while
// still showing every join and leave at ordinary volume. The zero value is a
// full budget.
type membershipLog struct {
	left        int
	windowStart time.Time
}

// allow reports whether one more membership line may be written, refilling the
// budget first when the window has rolled over. quiet is true on the line that
// spends the last of the budget, so the caller can say once that it is going
// quiet. The caller holds registry.mu, which is what keeps this free of a lock
// of its own.
func (m *membershipLog) allow(now time.Time) (ok, quiet bool) {
	if now.Sub(m.windowStart) >= membershipLogWindow {
		m.windowStart = now
		m.left = maxMembershipLogLines
	}
	if m.left <= 0 {
		return false, false
	}
	m.left--
	return true, m.left == 0
}

// sayQuiet reports that a stream has spent its join/leave budget, so an
// operator who sees a busy peer go silent in the log knows why.
func sayQuiet(peerId string) {
	log.Printf("[rv] %s used up its join/leave log budget, further ones are dropped for up to %s",
		short(peerId), membershipLogWindow)
}

// leaveLine is the "left room" line doUnregister would have written, carried
// back to the caller instead so it can be emitted with registry.mu released.
// write is false when the stream's budget refused it or there was nothing to
// report.
type leaveLine struct {
	peerId string
	room   string
	peers  int
	write  bool
	quiet  bool
}

func (l leaveLine) emit() {
	if !l.write {
		return
	}
	log.Printf("[rv] %s left room [%s] (%d peers)", short(l.peerId), logSafe(l.room), l.peers)
	if l.quiet {
		sayQuiet(l.peerId)
	}
}

type registry struct {
	mu sync.Mutex
	// room → the streams registered in it. Membership is tracked per STREAM,
	// not per peerId: two tabs of the app share one peerId, so keying rooms by
	// peerId meant either tab's rendezvous stream wiped the other tab's rooms.
	rooms map[string]map[*connectedClient]struct{}
	// peerId → that peer's live rendezvous streams.
	clients map[string]map[*connectedClient]struct{}
	// peerId → the room-code oracle budget SHARED by every stream that peer
	// holds, see maxEmptyRegisters. Kept here rather than on connectedClient
	// for the same reason roomsHeldByPeer sums across streams: a per-stream
	// budget is one a peer multiplies, and refills, by opening streams.
	// Entries live exactly as long as clients[peerId] does, so the map stays
	// bounded by the connection ceiling and not by anything a peer chooses.
	emptyRegisters map[string]*opBudget
	// peerId -> the membership budget shared by every stream that peer holds,
	// see maxJoinsPerPeer. Same lifetime as emptyRegisters.
	joins map[string]*opBudget
	// source bucket -> what every stream from it holds and may still spend,
	// see maxRoomsPerSource. An entry lives while any stream from that
	// source does, so the map is bounded by connections, not by anything a
	// peer chooses.
	sources map[string]*sourceState
	// Sum of len(c.rooms) over every live stream, kept incrementally because
	// the only alternative is walking the whole registry on every REGISTER.
	total int
	// Said once when total first reaches the ceiling, so the line does not
	// repeat per refused frame - which would be the disk-fill it prevents.
	totalCapLogged bool
	// protect, when set, tells the connection manager whether a peer holds
	// a rendezvous stream, so it never trims an open tab (see connMgrHigh).
	// Called under mu as a peer's first stream arrives and as its last one
	// goes, so the two can never land out of order. Nil in tests that do not
	// need it.
	protect func(peerId string, on bool)
}

func newRegistry() *registry {
	return &registry{
		rooms:          make(map[string]map[*connectedClient]struct{}),
		clients:        make(map[string]map[*connectedClient]struct{}),
		emptyRegisters: make(map[string]*opBudget),
		joins:          make(map[string]*opBudget),
		sources:        make(map[string]*sourceState),
	}
}

// sourceState is one source bucket's footprint in the registry and its
// budgets. held is the registrations its streams hold right now.
type sourceState struct {
	streams int
	held    int
	maxHeld int
	joins   *opBudget
	empty   *opBudget
}

// sourceKeysFor names the source buckets a connection from addr is budgeted
// under, or none for an address the per-source budgets do not apply to.
func sourceKeysFor(addr netip.Addr) (own, agg string) {
	if !addr.IsValid() || isProxyClassAddr(addr) {
		return "", ""
	}
	return clientBuckets(addr.String())
}

// sourceKeys returns the stream's source bucket keys that are set.
func (c *connectedClient) sourceKeys() []string {
	switch {
	case c.source == "":
		return nil
	case c.sourceAgg == "":
		return []string{c.source}
	default:
		return []string{c.source, c.sourceAgg}
	}
}

// attachSource counts a new stream against its source bucket, creating the
// bucket's state on its first stream. Caller holds r.mu.
func (r *registry) attachSource(key string, factor int) {
	st := r.sources[key]
	if st == nil {
		st = &sourceState{
			maxHeld: maxRoomsPerSource * factor,
			joins:   newOpBudget(maxJoinsPerSource*factor, joinWindow),
			empty:   newOpBudget(maxEmptyRegistersPerSource*factor, emptyRegisterWindow),
		}
		r.sources[key] = st
	}
	st.streams++
}

// detachSource is attachSource's inverse, for a stream leaving the
// registry. The budgets go with the last stream, like a peer's own. Caller
// holds r.mu.
func (r *registry) detachSource(key string) {
	st := r.sources[key]
	if st == nil {
		return
	}
	if st.streams--; st.streams <= 0 {
		delete(r.sources, key)
	}
}

// addStream admits a new rendezvous stream for a peer, or returns nil when the
// peer already holds maxStreamsPerPeer of them. An existing stream is never
// superseded: an earlier stream is far more likely to be the user's other tab
// than a stale session, and tearing it down made the two tabs reset each other
// forever, wiping the loser's room membership every round.
func (r *registry) addStream(peerId string, s rvStream) *connectedClient {
	return r.addStreamFrom(peerId, s, netip.Addr{})
}

// addStreamFrom is addStream for a stream whose connection came from addr,
// which decides the source buckets it is budgeted under.
func (r *registry) addStreamFrom(peerId string, s rvStream, addr netip.Addr) *connectedClient {
	r.mu.Lock()
	defer r.mu.Unlock()

	streams := r.clients[peerId]
	if len(streams) >= maxStreamsPerPeer {
		return nil
	}
	if streams == nil {
		streams = make(map[*connectedClient]struct{})
		r.clients[peerId] = streams
		if r.protect != nil {
			r.protect(peerId, true)
		}
	}
	// A second stream joins the budget the peer already has; it never gets a
	// fresh one.
	r.emptyRegisterBudget(peerId)
	if r.joins[peerId] == nil {
		r.joins[peerId] = newOpBudget(maxJoinsPerPeer, joinWindow)
	}
	c := newConnectedClient(peerId, s)
	c.source, c.sourceAgg = sourceKeysFor(addr)
	if c.source != "" {
		r.attachSource(c.source, 1)
	}
	if c.sourceAgg != "" {
		r.attachSource(c.sourceAgg, ipv6AggregateFactor)
	}
	streams[c] = struct{}{}
	return c
}

// emptyRegisterBudget returns the peerId's shared empty-register budget,
// creating it on the peer's first stream. Caller holds r.mu.
func (r *registry) emptyRegisterBudget(peerId string) *opBudget {
	b := r.emptyRegisters[peerId]
	if b == nil {
		b = newOpBudget(maxEmptyRegisters, emptyRegisterWindow)
		r.emptyRegisters[peerId] = b
	}
	return b
}

// isLive reports whether this stream is still in the registry; caller holds
// r.mu. A stream that has been evicted must not put itself back into a room:
// nothing would ever clean that entry up again (RELAY-02).
func (r *registry) isLive(c *connectedClient) bool {
	_, ok := r.clients[c.peerId][c]
	return ok
}

// peerInRoom reports whether any of the room's streams belongs to peerId.
func peerInRoom(members map[*connectedClient]struct{}, peerId string) bool {
	for m := range members {
		if m.peerId == peerId {
			return true
		}
	}
	return false
}

func (r *registry) sendTo(c *connectedClient, msg serverMsg) {
	select {
	case <-c.done:
		// The client is already gone; its read loop runs the cleanup.
		return
	default:
	}

	data, err := json.Marshal(msg)
	if err != nil {
		return
	}
	// The relay must hold its own OUTBOUND frames to the same maxMsgLen cap
	// it enforces INBOUND (readLoop) - see maxPeersPerFrame, which is sized
	// to keep every PEERS reply under this. Reaching here can only be a bug
	// in a caller's own chunking, so drop the frame loudly instead of
	// sending something the client's larger MAX_RENDEZVOUS_FRAME_BYTES
	// guard would abort its stream over anyway.
	if len(data) > maxMsgLen {
		log.Printf("[rv] BUG: outbound %s frame to %s is %d bytes (> %d), dropping", msg.Type, short(c.peerId), len(data), maxMsgLen)
		return
	}
	// 4-byte big-endian length prefix to match the JS client framing
	frame := make([]byte, 4+len(data))
	frame[0] = byte(len(data) >> 24)
	frame[1] = byte(len(data) >> 16)
	frame[2] = byte(len(data) >> 8)
	frame[3] = byte(len(data))
	copy(frame[4:], data)

	// Handed to this client's writer goroutine; the caller (some other peer's
	// read loop) never waits on the network.
	if !c.enqueue(frame) {
		// A full outbox means the peer is not draining its stream. Dropping it
		// is the point: the alternative is blocking the caller on a write that
		// will not complete, which is how one dead tab stalled a whole room.
		// It has missed frames either way, so it has to reconnect to resync.
		log.Printf("[rv] %s is not reading its stream, dropping it", short(c.peerId))
		diagRecord(c.peerId, relayDiagEvent{Kind: "rv.close", D: diagReason("reason", relayCloseOutboxFull)})
		c.shutdown()
	}
}

// registerOutcome tells readLoop how to answer one REGISTER attempt.
// registerJoined covers every case the client should be told it joined: a
// real join, an already-live membership (which gets a resync PEERS - see
// Finding 6), or a stream the registry has already let go of.
// registerCapped is the one refusal readLoop answers with REGISTER_FAILED;
// it is permanent until the peer frees up room, unlike
// registerOracleSilenced, which stays silent on purpose (see
// maxEmptyRegisters) so it never becomes the room-code oracle the budget
// exists to deny.
type registerOutcome int

const (
	registerJoined registerOutcome = iota
	registerCapped
	registerOracleSilenced
)

// roomsHeldByPeer sums len(c.rooms) over every stream a peerId currently
// holds. maxRoomsPerPeer bounds one PEER's footprint in the registry, but
// checking it against a single stream's own c.rooms let a peerId multiply
// its footprint by maxStreamsPerPeer just by opening more tabs - up to
// 32768 registrations for one identity (relay-audit.md finding 4). Summing
// across r.clients[peerId] closes that. Caller holds r.mu.
func (r *registry) roomsHeldByPeer(peerId string) int {
	total := 0
	for c := range r.clients[peerId] {
		total += len(c.rooms)
	}
	return total
}

// peersExcept lists the distinct peerIds in members other than excludePeer -
// one entry per peer, never the asker itself. Caller holds r.mu; the
// returned slice is a fresh copy, safe to use after unlocking.
func peersExcept(members map[*connectedClient]struct{}, excludePeer string) []string {
	seen := make(map[string]struct{}, len(members))
	others := make([]string, 0, len(members))
	for m := range members {
		if m.peerId == excludePeer {
			continue
		}
		if _, dup := seen[m.peerId]; dup {
			continue
		}
		seen[m.peerId] = struct{}{}
		others = append(others, m.peerId)
	}
	return others
}

// sendPeers answers a REGISTER with a room's member list, split into
// frames of at most maxPeersPerFrame peerIds each - see that constant for
// why one unbounded PEERS frame is unsafe. The client's PEERS handler adds
// every id it receives to a per-room Set (transport.ts), so several frames
// for one room compose correctly; the wire needs no continuation marker.
// An empty room still gets exactly one frame, which is what tells the
// client its REGISTER succeeded.
func (r *registry) sendPeers(c *connectedClient, room string, others []string) {
	if len(others) == 0 {
		r.sendTo(c, serverMsg{Type: "PEERS", Room: room, Peers: others})
		return
	}
	for i := 0; i < len(others); i += maxPeersPerFrame {
		end := i + maxPeersPerFrame
		if end > len(others) {
			end = len(others)
		}
		r.sendTo(c, serverMsg{Type: "PEERS", Room: room, Peers: others[i:end]})
	}
}

// refuseLocked answers one REGISTER with registerCapped for reason, saying
// line once per stream at most. Called with r.mu held; returns with it
// released, and writes the line after releasing it.
func (r *registry) refuseLocked(c *connectedClient, room, reason, line string) registerOutcome {
	say := !c.refusalLogged
	c.refusalLogged = true
	c.diagCapped++
	r.mu.Unlock()
	if say {
		log.Print(line)
	}
	diagRecord(c.peerId, relayDiagEvent{Kind: "rv.register", Room: diagRoomRef(room), D: diagReason("refused", reason)})
	return registerCapped
}

// distinctPeersAtLeast reports whether members holds at least n distinct
// peerIds, stopping as soon as it knows.
func distinctPeersAtLeast(members map[*connectedClient]struct{}, n int) bool {
	if len(members) < n {
		return false
	}
	seen := make(map[string]struct{}, n)
	for m := range members {
		seen[m.peerId] = struct{}{}
		if len(seen) >= n {
			return true
		}
	}
	return false
}

// register admits c into room. readLoop answers registerCapped with an
// explicit REGISTER_FAILED; registerOracleSilenced stays silent (see
// maxEmptyRegisters); every other path either really succeeded or is
// already indistinguishable from success to the client.
func (r *registry) register(c *connectedClient, room string) registerOutcome {
	r.mu.Lock()
	c.diagRegisters++

	// A stream the registry has already let go of - its read loop ended, or the
	// peer's last connection dropped and the libp2p backup cleaned up after it -
	// must not put itself back into a room, because nothing would ever remove
	// that entry again (RELAY-02).
	if !r.isLive(c) {
		r.mu.Unlock()
		return registerJoined
	}

	if _, already := c.rooms[room]; already {
		// Already a member on THIS stream: resend the room's current PEERS
		// instead of doing nothing. A repeat REGISTER used to get no reply
		// at all, so a client whose membership view had drifted - a
		// silently refused REGISTER (Finding 4) or a frame it silently
		// dropped (Finding 5) - had no way to ask the registry what it
		// actually thinks. Idempotent on the client (rememberRoomPeer into
		// a Set) and metered by the same membershipOps budget as every
		// other REGISTER, so it adds no new abuse surface (relay-audit.md
		// finding 6).
		others := peersExcept(r.rooms[room], c.peerId)
		r.mu.Unlock()
		r.sendPeers(c, room, others)
		diagRecord(c.peerId, relayDiagEvent{Kind: "rv.register", Room: diagRoomRef(room)})
		return registerJoined
	}
	held := r.roomsHeldByPeer(c.peerId)
	// Past the soft ceiling only a peer still inside its guaranteed rooms
	// gets in - see guaranteedRoomsPerPeer.
	if r.total >= maxTotalRegistrations && held >= guaranteedRoomsPerPeer {
		sayCapped := !r.totalCapLogged
		r.totalCapLogged = true
		c.diagCapped++
		r.mu.Unlock()
		if sayCapped {
			log.Printf("[rv] registry is at its %d-registration ceiling, only peers under %d rooms may join more", maxTotalRegistrations, guaranteedRoomsPerPeer)
		}
		diagRecord(c.peerId, relayDiagEvent{Kind: "rv.register", Room: diagRoomRef(room), D: diagReason("refused", "capped")})
		return registerCapped
	}
	if held >= maxRoomsPerPeer {
		sayCapped := !c.roomCapLogged
		c.roomCapLogged = true
		c.diagCapped++
		r.mu.Unlock()
		// Every line the registry writes is emitted with the lock released.
		// log.Printf takes its own mutex and then writes to stderr
		// synchronously - in docker, straight into the json-file logging driver
		// - so a line written under the single global registry lock puts every
		// other join and leave in the process behind that one write(2).
		if sayCapped {
			log.Printf("[rv] %s hit the %d-room cap, ignoring further REGISTERs", short(c.peerId), maxRoomsPerPeer)
		}
		diagRecord(c.peerId, relayDiagEvent{Kind: "rv.register", Room: diagRoomRef(room), D: diagReason("refused", "capped")})
		return registerCapped
	}
	for _, k := range c.sourceKeys() {
		if st := r.sources[k]; st != nil && st.held >= st.maxHeld {
			return r.refuseLocked(c, room, "source-capped",
				fmt.Sprintf("[rv] %s's network holds its %d-registration share, ignoring further REGISTERs", short(c.peerId), st.maxHeld))
		}
	}

	members := r.rooms[room]
	if !peerInRoom(members, c.peerId) && distinctPeersAtLeast(members, maxPeersPerRoom) {
		return r.refuseLocked(c, room, "room-full",
			fmt.Sprintf("[rv] room [%s] is at its %d-peer cap, refusing %s", logSafe(room), maxPeersPerRoom, short(c.peerId)))
	}
	// Every new membership is charged, to the peer and to its source, before
	// anything about the room's population is consulted: this refusal must
	// come out the same for an empty room and a populated one, or it would
	// be the oracle the empty-register budget below exists to deny.
	now := time.Now()
	joinBudgets := []*opBudget{r.joins[c.peerId]}
	emptyBudgets := []*opBudget{r.emptyRegisterBudget(c.peerId)}
	for _, k := range c.sourceKeys() {
		if st := r.sources[k]; st != nil {
			joinBudgets = append(joinBudgets, st.joins)
			emptyBudgets = append(emptyBudgets, st.empty)
		}
	}
	if joinBudgets[0] == nil {
		// Cannot happen for a live stream - addStreamFrom creates the budget
		// and evict drops it with the peer's last stream - but a nil here
		// would panic the whole relay, so it gets a fresh one instead.
		joinBudgets[0] = newOpBudget(maxJoinsPerPeer, joinWindow)
		r.joins[c.peerId] = joinBudgets[0]
	}
	if !allowAll(now, joinBudgets...) {
		return r.refuseLocked(c, room, "join-rate",
			fmt.Sprintf("[rv] %s is joining rooms faster than its budget allows, ignoring", short(c.peerId)))
	}
	// Whether the room has an OTHER member has to be read right here, under
	// the same lock that is about to add c to it - a second lookup after
	// unlocking could race a concurrent register into the same room and
	// charge (or spare) the wrong REGISTER. An empty room is the oracle a
	// code guesser is fishing for, so THAT case also spends the empty-room
	// budget, per peer and per source.
	if len(members) == 0 && !allowAll(now, emptyBudgets...) {
		c.diagOracleSilenced++
		r.mu.Unlock()
		diagRecord(c.peerId, relayDiagEvent{Kind: "rv.register", Room: diagRoomRef(room), D: diagReason("refused", "oracle")})
		return registerOracleSilenced
	}
	if members == nil {
		members = make(map[*connectedClient]struct{})
		r.rooms[room] = members
	}
	// Only a peer's FIRST stream in a room is a join the rest of the room hears
	// about. A second tab carries the same peerId, which everybody has already
	// dialled, so announcing it again would only churn their dials.
	announce := !peerInRoom(members, c.peerId)
	members[c] = struct{}{}
	c.rooms[room] = struct{}{}
	r.total++
	for _, k := range c.sourceKeys() {
		if st := r.sources[k]; st != nil {
			st.held++
		}
	}

	// Snapshot under the lock: who to notify (every stream except this peer's
	// own) and the peer list the joiner gets (one entry per distinct peerId,
	// never the joiner itself).
	targetClients := make([]*connectedClient, 0, len(members))
	others := make([]string, 0, len(members))
	seen := make(map[string]struct{}, len(members))
	for m := range members {
		if m.peerId == c.peerId {
			continue
		}
		targetClients = append(targetClients, m)
		if _, dup := seen[m.peerId]; dup {
			continue
		}
		seen[m.peerId] = struct{}{}
		others = append(others, m.peerId)
	}

	// Decide whether the join line is affordable while the budget is still
	// under the lock that guards it, and write it once the lock is gone.
	sayJoin, quiet := c.joinLeaveLog.allow(time.Now())

	r.mu.Unlock()

	if sayJoin {
		log.Printf("[rv] %s joined room [%s] (%d peers)", short(c.peerId), logSafe(room), len(others)+1)
		if quiet {
			sayQuiet(c.peerId)
		}
	}

	// Send notifications outside the lock. The joiner's own PEERS goes first:
	// it is the frame that answers the REGISTER, and queuing it behind a
	// broadcast to everyone else only delays the join for no reason.
	r.sendPeers(c, room, others)
	diagRecord(c.peerId, relayDiagEvent{Kind: "rv.register", Room: diagRoomRef(room)})
	if !announce {
		return registerJoined
	}
	for _, tc := range targetClients {
		r.sendTo(tc, serverMsg{
			Type: "PEER_JOINED",
			Room: room,
			Peer: c.peerId,
		})
	}
	return registerJoined
}

func (r *registry) unregister(c *connectedClient, room string) {
	r.mu.Lock()
	c.diagUnregisters++
	// Same guard as register: a stream the registry has let go of no longer
	// speaks for anyone.
	if !r.isLive(c) {
		r.mu.Unlock()
		return
	}
	targets, line := r.doUnregister(c, room)
	r.mu.Unlock()

	line.emit()
	diagRecord(c.peerId, relayDiagEvent{Kind: "rv.unregister", Room: diagRoomRef(room)})

	// Send notifications outside the lock
	for _, tc := range targets {
		r.sendTo(tc, serverMsg{
			Type: "PEER_LEFT",
			Room: room,
			Peer: c.peerId,
		})
	}
}

// caller must hold r.mu
// returns the list of clients to notify about the departure, and the log line
// the caller should emit once it has released the lock. That list is empty
// when the peer is still in the room on another of its own streams: from the
// rest of the room's point of view nobody left, and a PEER_LEFT would stop
// them dialling a peer that is still there.
func (r *registry) doUnregister(c *connectedClient, room string) ([]*connectedClient, leaveLine) {
	members := r.rooms[room]
	if members == nil {
		return nil, leaveLine{}
	}
	if _, joined := members[c]; !joined {
		return nil, leaveLine{}
	}
	delete(members, c)
	delete(c.rooms, room)
	r.total--
	for _, k := range c.sourceKeys() {
		if st := r.sources[k]; st != nil {
			st.held--
		}
	}
	// A transient spike past the ceiling logs one line and sets
	// totalCapLogged, then falls silent for the rest of the process even
	// after total drops back down. Clear the flag here so the NEXT spike
	// gets its own line (relay-audit.md finding 12).
	if r.total < maxTotalRegistrations {
		r.totalCapLogged = false
	}

	line := leaveLine{peerId: c.peerId, room: room}
	line.write, line.quiet = c.joinLeaveLog.allow(time.Now())
	if line.write {
		// The peer count exists only to fill in this line, so it is only worth
		// the map when the line is actually going to be written.
		line.peers = distinctPeers(members)
	}

	if len(members) == 0 {
		delete(r.rooms, room)
		return nil, line
	}
	// The peer is still in the room on another of its own streams - the user's
	// other tab - so from the rest of the room's point of view nobody left and
	// there is nobody to notify. This is the common case while a multi-tab peer
	// disconnects, and it used to build a targets slice only to throw it away.
	if peerInRoom(members, c.peerId) {
		return nil, line
	}

	// Nothing left in the room belongs to the departing peer, so every
	// remaining stream is one to notify.
	targets := make([]*connectedClient, 0, len(members))
	for m := range members {
		targets = append(targets, m)
	}
	return targets, line
}

// distinctPeers counts peerIds rather than streams: two tabs of one peer are
// one peer to everybody else in the room.
func distinctPeers(members map[*connectedClient]struct{}) int {
	seen := make(map[string]struct{}, len(members))
	for m := range members {
		seen[m.peerId] = struct{}{}
	}
	return len(seen)
}

// departure is one PEER_LEFT waiting to go out once the lock is released.
type departure struct {
	room   string
	client *connectedClient
}

// evict takes one stream out of every room it joined and out of r.clients.
// Caller must hold r.mu; the returned notifications are sent, and the returned
// lines logged, without it.
func (r *registry) evict(c *connectedClient) ([]departure, []leaveLine) {
	var notifications []departure
	var lines []leaveLine
	for room := range c.rooms {
		targets, line := r.doUnregister(c, room)
		if line.write {
			lines = append(lines, line)
		}
		for _, tc := range targets {
			notifications = append(notifications, departure{room, tc})
		}
	}
	streams := r.clients[c.peerId]
	delete(streams, c)
	for _, k := range c.sourceKeys() {
		r.detachSource(k)
	}
	if len(streams) == 0 {
		delete(r.clients, c.peerId)
		// The budget outlives every stream but the last, so cycling streams
		// buys no refill; only a full reconnect does, and that costs a libp2p
		// connection the connection manager already bounds.
		delete(r.emptyRegisters, c.peerId)
		delete(r.joins, c.peerId)
		if r.protect != nil {
			r.protect(c.peerId, false)
		}
	}
	return notifications, lines
}

// removeClient drops ONE stream: the rooms that stream registered, and nothing
// else. Another stream of the same peerId - the user's other tab - keeps its
// own memberships, which is the whole reason the registry is keyed by stream.
// It returns how many streams that peer still has open.
func (r *registry) removeClient(c *connectedClient) int {
	r.mu.Lock()
	if !r.isLive(c) {
		left := len(r.clients[c.peerId])
		r.mu.Unlock()
		c.shutdown()
		return left
	}
	notifications, lines := r.evict(c)
	left := len(r.clients[c.peerId])
	r.mu.Unlock()

	// Stop this client's writer goroutine, otherwise it outlives the session
	// for as long as the process runs.
	c.shutdown()

	for _, l := range lines {
		l.emit()
	}

	// Send notifications outside the lock
	for _, n := range notifications {
		r.sendTo(n.client, serverMsg{
			Type: "PEER_LEFT",
			Room: n.room,
			Peer: c.peerId,
		})
	}
	return left
}

// disconnectPeer drops every stream a peerId holds. It is the libp2p-level
// backup for the read loop and only runs once the peer has no connection left
// at all, so there is no other tab of that peer to protect at that point.
func (r *registry) disconnectPeer(peerId string) {
	r.mu.Lock()

	streams := r.clients[peerId]
	if len(streams) == 0 {
		r.mu.Unlock()
		return
	}
	doomed := make([]*connectedClient, 0, len(streams))
	for c := range streams {
		doomed = append(doomed, c)
	}
	// Evicting the streams one at a time means the room only reports the peer
	// as gone when its last stream leaves, so PEER_LEFT is still sent once.
	var notifications []departure
	var lines []leaveLine
	for _, c := range doomed {
		n, l := r.evict(c)
		notifications = append(notifications, n...)
		lines = append(lines, l...)
	}

	r.mu.Unlock()

	for _, l := range lines {
		l.emit()
	}
	lifecycleLogf("[rv] %s disconnected", short(peerId))
	// One rv.close per evicted stream, plus one peer.disconnect for the
	// libp2p-level event itself: this is the ONE case where a stream's
	// rooms are torn down before its own readLoop had a chance to notice
	// and record its own close reason - "evicted" names exactly that.
	for range doomed {
		diagRecord(peerId, relayDiagEvent{Kind: "rv.close", D: diagReason("reason", relayCloseEvicted)})
	}
	diagRecord(peerId, relayDiagEvent{Kind: "peer.disconnect"})

	// Stop the writer goroutines, otherwise they outlive the session for as
	// long as the process runs.
	for _, c := range doomed {
		c.shutdown()
	}

	// Send notifications outside the lock
	for _, n := range notifications {
		r.sendTo(n.client, serverMsg{
			Type: "PEER_LEFT",
			Room: n.room,
			Peer: peerId,
		})
	}
}

// ── Stream handler ────────────────────────────────────────────────────────────

// rvReadStream is what the read loop needs from a stream, split from
// rvStream (the write side, used by addStream/connectedClient/writeLoop) so a
// fake implementing just these methods can drive readLoop - including the
// idle-timeout path - without a real libp2p connection. network.Stream
// satisfies this implicitly.
type rvReadStream interface {
	rvStream
	io.Reader
	SetReadDeadline(time.Time) error
}

func (r *registry) handleStream(s network.Stream) {
	peerId := s.Conn().RemotePeer().String()
	lifecycleLogf("[rv] %s opened rendezvous stream", short(peerId))
	diagRecord(peerId, relayDiagEvent{Kind: "rv.open"})

	// Every stream stands on its own; an earlier stream from the same peerId is
	// left alone. Two tabs of the app share a peerId (the libp2p key lives in
	// localStorage and there is no leader election), so superseding meant each
	// tab reset the other's stream, the client reconnected two seconds later and
	// reset it back - a permanent flap that wiped the loser's rooms every round.
	// A stream that registers after the registry has let it go is what RELAY-02
	// was really about, and register/unregister guard that directly.
	// The connection's address decides which source buckets this stream is
	// budgeted under - see maxRoomsPerSource.
	var addr netip.Addr
	if ip, err := manet.ToIP(s.Conn().RemoteMultiaddr()); err == nil {
		addr, _ = netip.AddrFromSlice(ip)
		addr = addr.Unmap()
	}
	c := r.addStreamFrom(peerId, s, addr)
	if c == nil {
		lifecycleLogf("[rv] %s already holds %d rendezvous streams, refusing another", short(peerId), maxStreamsPerPeer)
		diagRecord(peerId, relayDiagEvent{Kind: "rv.close", D: diagReason("reason", relayCloseStreamCap)})
		s.Reset()
		return
	}

	reason := r.readLoop(s, peerId, c)

	// The count matters now that a peerId can hold several streams: "stream
	// closed" alone no longer means the peer is gone. removeClient is also
	// what tears the stream down (via c.shutdown) - the idle-timeout case
	// above ends up here exactly like any other read error.
	lifecycleLogf("[rv] %s stream closed (%d still open, reason=%s)", short(peerId), r.removeClient(c), reason)
}

// readLoop reassembles length-prefixed frames from a rendezvous stream and
// dispatches each one, until s.Read errors - including an idle or liveness
// timeout, see rendezvousIdleTimeout and rendezvousLivenessTimeout. Split
// out of handleStream so a fake satisfying only rvReadStream can exercise
// it in tests.
func (r *registry) readLoop(s rvReadStream, peerId string, c *connectedClient) string {
	// Read loop - reassemble length-prefixed frames
	buf := make([]byte, 0, 512)
	tmp := make([]byte, 4096)

	// Every complaint this stream can provoke comes out of one small budget:
	// maxMsgLen has no lower bound, so a peer can stream tiny junk frames at
	// line rate and would otherwise get a log line for each one. The
	// rv.send.fail event that goes with a complaint is recorded only when the
	// line is: unbudgeted, a peer sending junk filled its telemetry ring with
	// them, and the relay held every such ring until it restarted.
	budget := &logBudget{left: maxStreamLogLines}
	membershipOps := newOpBudget(maxMembershipOps, membershipOpWindow)
	warn := func(format string, args ...any) bool {
		if !budget.allow() {
			return false
		}
		log.Printf(format, args...)
		if budget.spent() {
			log.Printf("[rv] %s used up its log budget, further complaints about this stream are dropped", short(peerId))
		}
		return true
	}

	// Set once the stream has registered a room; from then on it gets
	// rendezvousLivenessTimeout instead of rendezvousIdleTimeout.
	registered := false
	// The reason this loop eventually exits with, recorded once below as one
	// rv.close event - see readLoopCloseReason (telemetry.go) and
	// relayCloseGraceful and its siblings for the vocabulary.
	reason := relayCloseGraceful

readLoop:
	for {
		// A stream that never registers would otherwise pin this goroutine
		// and its registry entry forever - see rendezvousIdleTimeout. A
		// stream that HAS registered is no longer indefinitely silent
		// either - see rendezvousLivenessTimeout.
		if registered {
			s.SetReadDeadline(time.Now().Add(rendezvousLivenessTimeout))
		} else {
			s.SetReadDeadline(time.Now().Add(rendezvousIdleTimeout))
		}
		n, err := s.Read(tmp)
		if err != nil {
			reason = readLoopCloseReason(err, registered)
			break
		}
		buf = append(buf, tmp[:n]...)

		for len(buf) >= 4 {
			msgLen := int(buf[0])<<24 | int(buf[1])<<16 | int(buf[2])<<8 | int(buf[3])
			// Reject oversized frames to prevent memory DoS. Abort the whole
			// stream - a plain `break` here would leave the bad length header in
			// buf and re-trip on every subsequent read while buf grows unbounded.
			if msgLen > maxMsgLen {
				warn("[rv] message too large from %s: %d bytes, closing stream", short(peerId), msgLen)
				diagRecord(peerId, relayDiagEvent{Kind: "rv.frame.oversize", D: map[string]any{"bytes": msgLen}})
				s.Reset()
				reason = relayCloseFrameOversize
				break readLoop
			}
			if len(buf) < 4+msgLen {
				break
			}
			payload := buf[4 : 4+msgLen]
			buf = buf[4+msgLen:]

			var msg clientMsg
			if err := json.Unmarshal(payload, &msg); err != nil {
				if warn("[rv] bad message from %s: %v", short(peerId), err) {
					diagRecord(peerId, relayDiagEvent{Kind: "rv.send.fail", D: diagReason("reason", "malformed")})
				}
				continue
			}

			if msg.Type == "REGISTER" || msg.Type == "UNREGISTER" {
				if !validRoom(msg.Room) {
					if warn("[rv] %s sent an unusable room id (%d bytes), ignoring", short(peerId), len(msg.Room)) {
						diagRecord(peerId, relayDiagEvent{Kind: "rv.send.fail", D: diagReason("reason", "bad-room")})
					}
					if msg.Type == "REGISTER" {
						r.sendTo(c, serverMsg{Type: "REGISTER_FAILED", Room: msg.Room})
					}
					continue
				}
			}

			switch msg.Type {
			case "REGISTER", "UNREGISTER":
				// Refuse the OPERATION, not just its log line. Each membership
				// change fans a frame out to every other stream in the room,
				// and a peer flapping one shared room could fill another
				// member's outbox - at which point sendTo drops that
				// member, and dropping it evicts it from every room it holds,
				// including rooms the flapper was never in. A real client
				// registers each room once per connection.
				if !membershipOps.allow(time.Now()) {
					if warn("[rv] %s is changing rooms faster than %d/%s, ignoring", short(peerId), maxMembershipOps, membershipOpWindow) {
						diagRecord(peerId, relayDiagEvent{Kind: "rv.send.fail", Room: diagRoomRef(msg.Room), D: diagReason("reason", "rate-limited")})
					}
					if msg.Type == "REGISTER" {
						r.sendTo(c, serverMsg{Type: "REGISTER_FAILED", Room: msg.Room})
					}
					continue
				}
				if msg.Type == "REGISTER" {
					switch r.register(c, msg.Room) {
					case registerOracleSilenced:
						// The room-code-guessing oracle case: warn and drop
						// exactly like an exhausted membershipOps above - no
						// PEERS goes out, so the guess gets no answer. This
						// is the one refusal that must never become
						// REGISTER_FAILED (relay-audit.md finding 4).
						warn("[rv] %s exhausted its empty-room register budget (%d/%s), ignoring", short(peerId), maxEmptyRegisters, emptyRegisterWindow)
					case registerCapped:
						// Every other refusal path used to return success by
						// default, leaving the client believing it joined a
						// room that never saw it. REGISTER_FAILED is
						// additive on the wire; handleRendezvousMsg already
						// ignores unknown types (transport.ts).
						r.sendTo(c, serverMsg{Type: "REGISTER_FAILED", Room: msg.Room})
					case registerJoined:
						registered = true
					}
				} else {
					r.unregister(c, msg.Room)
				}
			case "PING":
				// Reading it already re-armed the deadline above; the reply
				// is for the CLIENT's benefit. A half-open link (a phone
				// carried from Wi-Fi to cellular) looks identical to an idle
				// one from the client side, so without an answer it has no
				// way to tell a live relay from a socket that will never
				// deliver anything again. Through sendTo like every other
				// server frame, so it shares the same bounded outbox and a
				// peer that stops reading is dropped rather than blocking
				// this loop. Old clients ignore unknown frame types.
				r.sendTo(c, serverMsg{Type: "PONG"})
			default:
				if warn("[rv] unknown type from %s: %s", short(peerId), logSafe(msg.Type)) {
					diagRecord(peerId, relayDiagEvent{Kind: "rv.send.fail", D: diagReason("reason", "unknown-type")})
				}
			}
		}
	}

	diagRecord(peerId, relayDiagEvent{Kind: "rv.close", D: diagReason("reason", reason)})
	return reason
}

// relayMaxConns is how many libp2p connections the relay holds at once - one
// per open tab, plus the second node device sync starts - and every other
// connection, stream, reservation and circuit ceiling below is sized from
// it. RELAY_MAX_CONNS sets it; past it a new connection is refused at
// accept, which a client retries, rather than an established one being
// dropped. Measured at about 140-180 KB of relay memory per tab and 25-33 KB
// per live circuit, the default is roughly 550 MB with every connection and
// circuit in use: lower it on a small box, and keep GOMEMLIMIT
// (RELAY_GOMEMLIMIT in the compose file) above what it allows. See
// deploy/README.md, "Relay capacity".
var relayMaxConns = parseRelayMaxConns(os.Getenv("RELAY_MAX_CONNS"))

const (
	defaultRelayMaxConns = 2048
	minRelayMaxConns     = 64
	maxRelayMaxConns     = 1 << 16
)

func parseRelayMaxConns(raw string) int {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return defaultRelayMaxConns
	}
	n, err := strconv.Atoi(raw)
	if err != nil {
		log.Printf("[relay] ignoring RELAY_MAX_CONNS=%q: not a number, using %d", raw, defaultRelayMaxConns)
		return defaultRelayMaxConns
	}
	return min(max(n, minRelayMaxConns), maxRelayMaxConns)
}

// The connection manager's watermarks. It does not trim idle peers and it is
// not a hard stop: every 10 s, once connMgrHigh connections are open, it closes
// connections past their one-minute grace, lowest value first, until those
// number connMgrLow. At the old 256/512 that evicted more than half of all
// tabs about every 70 s as soon as 512 were connected, the same unlucky ones
// each time, each eviction a PEER_LEFT to all their rooms and a reconnect
// storm. Now a peer holding a rendezvous stream - every open tab - is
// protected and never trimmed (registry.protect), the hard ceiling is the
// resource manager's at relayMaxConns, and trimming only ever reaches
// connections that never got as far as a rendezvous stream.
var (
	connMgrHigh = relayMaxConns
	connMgrLow  = relayMaxConns * 3 / 4
)

// rendezvousProtectTag marks a peer the connection manager must not trim.
const rendezvousProtectTag = "rendezvous"

// newConnManager builds the relay's connection manager. Options are for
// tests, which need a grace period shorter than a minute.
func newConnManager(opts ...connmgr.Option) (*connmgr.BasicConnMgr, error) {
	return connmgr.NewConnManager(connMgrLow, connMgrHigh, opts...)
}

// relayResources lifts the circuit-relay reservation ceilings for the same
// reason newResourceManager lifts the connection ones: behind Traefik every
// client reaches this process from ONE source IP, so go-libp2p's default
// MaxReservationsPerIP of 8 (circuitv2/relay/resources.go) is not a per-user
// limit at all - it is a global cap of 8 reservations for the whole
// deployment, and WithInfiniteLimits does not touch it (it only clears the
// per-circuit duration and byte Limit). A browser cannot listen, so every
// inbound connection to a peer runs through its relay reservation: past the
// ninth user, peers simply could not reach each other, and the app reported
// it as a reservation timeout.
//
// The per-address cap those lifts gave up lives in reservationGate
// (relaygate.go) instead, which applies it only where the relay really sees
// a client's address and not to the proxy's.
func relayResources() relayv2.Resources {
	res := relayv2.DefaultResources()
	// One per connection the relay will hold: a tab past this got
	// RESERVATION_REFUSED, which leaves a browser undialable, and rebuilt its
	// node in a loop.
	res.MaxReservations = relayMaxConns
	// Per-IP and per-ASN here cannot tell the proxy from a client, and the
	// proxy is every user at once; reservationGate does the per-address
	// limiting that can.
	res.MaxReservationsPerIP = relayMaxConns
	res.MaxReservationsPerASN = relayMaxConns
	// MaxCircuits is the fourth ceiling relayv2.DefaultResources() sets, and
	// this function used to leave it alone at the default: 16 COMBINED
	// circuits per peer, counting both directions (source or destination).
	// A peer with more than 16 live relayed connections - one per online
	// phonebook contact, easy in a busy room - got RESOURCE_LIMIT_EXCEEDED
	// on the 17th dial and every later one, including a mid-call re-dial
	// after a network flap (relay-audit.md finding 1). WithInfiniteLimits
	// below does not touch this counter: it only clears the per-circuit
	// duration and byte Limit, which is why it made the problem worse
	// instead of fixing it - circuits stopped churning and started
	// accumulating.
	//
	// Lifted to connMgrHigh for the same reason as the three ceilings
	// above: the resource manager's circuit limits (relayCircuitLimits) are
	// the real bound, 128 each way per peer and relayCircuits relay-wide,
	// not this count.
	res.MaxCircuits = connMgrHigh
	return res
}

// Circuits are unlimited on purpose, and this has been tried the other way.
// A finite per-circuit limit (24 h and 4 GiB, from the 2026-09-02 review)
// looked like a free abuse bound: a day covers any session and nothing in
// this app moves gigabytes over a circuit. It is not free. The relay copies
// the limit into the HOP and STOP replies, and js-libp2p marks a circuit
// that carries ANY limit as "limited", which changes how every browser
// treats it:
//
//   - dialProtocol only reuses an existing connection when it has no limit
//     (connection-manager/utils.js findExistingConnection). With every
//     circuit limited, each stream open started a fresh dial through the
//     relay instead of using the circuit both peers already had. Those
//     dials timed out, and the app's direct stream, which carries profiles,
//     DMs, read receipts and call presence, took thirty seconds to come up
//     instead of three. On a phone that never managed a WebRTC upgrade it
//     never came up at all.
//   - gossipsub does not peer over a limited connection unless told to, so
//     room messages waited for the WebRTC upgrade as well.
//
// Circuits here are the primary transport for the life of a tab, not the
// hole-punching stepping stone the "limited" flag was designed around, so
// they must not carry a limit at all. The abuse bound is the resource
// manager and relayResources above: per-peer and global reservation and
// circuit counts. Those resource-manager numbers used to be go-libp2p's
// generic service defaults, scaled by the host's memory, which nobody had
// chosen for a relay; relayCircuitLimits and relaySystemLimits now set them
// explicitly.

// No circuit ACL. One was tried on 2026-09-02: AllowConnect required both
// ends of a circuit to hold a live rendezvous stream, which is how an app
// peer looks from here. It broke calls between a phone and a browser the
// same day. A rendezvous stream is not live at the instant a circuit is
// asked for far more often than it looks: a page reload closes it
// gracefully and reopens it a second or two later, and a backgrounded
// Android tab throttles its 20 s PING to once a minute, so the liveness
// timeout evicts the stream every 60 s while the phone is in a pocket.
// Every such gap refused or closed the circuit that the WebRTC signalling
// and the relayed stream ride on, and the two sides never got a proven
// stream. Gating connects on registry state would need a grace window
// keyed by peerId, not by stream, and that is a different design; the
// abuse bound is the resource manager, see the note on unlimited circuits.

// Connection limits for a PUBLIC source address - a connection the relay
// really sees a client's address on. go-libp2p's defaults (8 per address,
// 0.2 new a second) were lifted wholesale when every browser was found to
// arrive from Traefik's one address, and with them went any bound on one
// host: a single machine could open 1024 connections and hold every
// reservation on the relay. These are the realistic numbers again, applied
// only where they mean one client's network, never to a proxy (see
// proxyPrefixLimits).
//
// 64 connections is a household or office behind one NAT, each person with
// a tab or two and a device-sync node, all reconnecting at once after a
// relay restart - which the burst of the same size covers. IPv6 is held per
// /64 with an aggregate for the /48, like every other per-client budget.
const (
	maxConnsPerAddr      = 64
	maxConnsPerAggregate = maxConnsPerAddr * ipv6AggregateFactor
	newConnsPerAddrRPS   = 1.0
)

// proxyPrefixLimits are the source prefixes held only to the global
// ceilings: loopback, the private and CGNAT ranges - where a proxy lives and
// no internet client can connect from - and the literal entries of
// TRUSTED_PROXY_CIDRS, for a proxy on a public address. A matching prefix
// replaces the per-subnet limits, so none of them is ever a per-user cap on
// what is really the whole service. Most specific first, as the resource
// manager requires.
func proxyPrefixLimits() (v4, v6 []rcmgr.NetworkPrefixLimit) {
	add := func(p netip.Prefix, n int) {
		l := rcmgr.NetworkPrefixLimit{Network: p.Masked(), ConnCount: n}
		if p.Addr().Is4() {
			v4 = append(v4, l)
		} else {
			v6 = append(v6, l)
		}
	}
	add(netip.MustParsePrefix("127.0.0.0/8"), math.MaxInt)
	add(netip.MustParsePrefix("::1/128"), math.MaxInt)
	for _, c := range []string{"10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16", "fc00::/7", "fe80::/10"} {
		add(netip.MustParsePrefix(c), relayMaxConns)
	}
	for _, p := range trustedProxies.literalPrefixes() {
		add(p, relayMaxConns)
	}
	return v4, v6
}

// relayCircuits is how many circuits the relay carries at once: four per
// connection at the ceiling, and never fewer than the 2048 it has always
// allowed. A circuit is kept for the life of both tabs, one per pair of
// online room members, so a fully online 50-member room alone is 1,225 of
// them; each costs the relay about 30 KB.
var relayCircuits = max(2048, 4*relayMaxConns)

// Per peer, as a circuit's source and as its destination: one per online
// contact in a busy room, twice over.
const relayCircuitsPerPeer = 128

// relayCircuitLimits pins the resource-manager limits the relay service
// and its hop and stop protocols run under. WithInfiniteLimits has to stay
// (see the note on unlimited circuits), so these are what bound circuits:
// how many are open at once relay-wide, and how many one peer holds.
//
// They were go-libp2p's generic service and protocol defaults before,
// scaled by an eighth of the host's memory: on a small VPS about 700
// concurrent circuits relay-wide and 64 per peer as a source. The numbers
// here are no tighter than that on any box the relay runs on today - a
// circuit carries a call's signalling, and a tighter number would fail
// calls - but they are now chosen rather than inherited, and do not grow
// with RAM. Each circuit is one inbound hop stream and one outbound stop
// stream, plus 2 x BufferSize (4 KiB) of buffer charged to the service.
// The streams themselves are what newResourceManager's System limits are
// sized for, so these are the ones that bind.
func relayCircuitLimits(limits *rcmgr.PartialLimitConfig) {
	if limits.Service == nil {
		limits.Service = map[string]rcmgr.ResourceLimits{}
	}
	if limits.ServicePeer == nil {
		limits.ServicePeer = map[string]rcmgr.ResourceLimits{}
	}
	if limits.Protocol == nil {
		limits.Protocol = map[protocol.ID]rcmgr.ResourceLimits{}
	}
	if limits.ProtocolPeer == nil {
		limits.ProtocolPeer = map[protocol.ID]rcmgr.ResourceLimits{}
	}
	// relayCircuits at once relay-wide, and their buffers with room to
	// spare.
	limits.Service[relayv2.ServiceName] = rcmgr.ResourceLimits{
		StreamsInbound:  rcmgr.LimitVal(relayCircuits),
		StreamsOutbound: rcmgr.LimitVal(relayCircuits),
		Streams:         rcmgr.LimitVal(2 * relayCircuits),
		Memory:          rcmgr.LimitVal64(max(64<<20, int64(relayCircuits)*16<<10)),
	}
	// One peer: relayCircuitsPerPeer circuits it opened and as many it is
	// the target of.
	limits.ServicePeer[relayv2.ServiceName] = rcmgr.ResourceLimits{
		StreamsInbound:  rcmgr.LimitVal(relayCircuitsPerPeer),
		StreamsOutbound: rcmgr.LimitVal(relayCircuitsPerPeer),
		Streams:         rcmgr.LimitVal(2 * relayCircuitsPerPeer),
		Memory:          rcmgr.LimitVal64(16 << 20),
	}
	limits.Protocol[circuitproto.ProtoIDv2Hop] = rcmgr.ResourceLimits{
		StreamsInbound: rcmgr.LimitVal(relayCircuits),
		Streams:        rcmgr.LimitVal(2 * relayCircuits),
	}
	limits.ProtocolPeer[circuitproto.ProtoIDv2Hop] = rcmgr.ResourceLimits{
		StreamsInbound: rcmgr.LimitVal(relayCircuitsPerPeer),
		Streams:        rcmgr.LimitVal(2 * relayCircuitsPerPeer),
	}
	limits.Protocol[circuitproto.ProtoIDv2Stop] = rcmgr.ResourceLimits{
		StreamsOutbound: rcmgr.LimitVal(relayCircuits),
		Streams:         rcmgr.LimitVal(2 * relayCircuits),
	}
	limits.ProtocolPeer[circuitproto.ProtoIDv2Stop] = rcmgr.ResourceLimits{
		StreamsOutbound: rcmgr.LimitVal(relayCircuitsPerPeer),
		Streams:         rcmgr.LimitVal(2 * relayCircuitsPerPeer),
	}
}

// The memory go-yamux reserves from the resource manager for every open
// stream: its initial receive window, charged in full the moment the stream
// opens (go-yamux session.go). A circuit is two of them, one on each end's
// connection, and a tab's rendezvous stream is one more.
const yamuxStreamWindow = 256 << 10

// newResourceManager builds the libp2p resource manager for the relay.
// Extracted so main_test.go can assert the ceilings it sets.
func newResourceManager() (network.ResourceManager, error) {
	return newResourceManagerFrom(rcmgr.DefaultLimits.AutoScale())
}

// relaySystemLimits pins what newResourceManager does not leave to the
// host's size. The scaled defaults it replaces were sized at an eighth of the
// host's RAM - 384 MiB of accounting on a 2 GB VPS - and go-yamux charges a
// stream's whole 256 KiB window against them up front, though a quiet stream
// really holds a few kilobytes. So memory accounting, not any limit chosen
// here, capped the relay at about 580 circuits on 2 GB (980 on 4 GB), short
// of one fully online 50-member room, and every circuit past it failed with
// RESOURCE_LIMIT_EXCEEDED; the streams defaults were as short of a tab per
// connection. These are counted from relayMaxConns instead: a rendezvous
// stream per connection, relayCircuits circuits, and half a connection's
// worth of short-lived streams (identify, ping, reservations), with memory
// enough that every one of those streams can be open and the circuit
// buffers still fit. What protects the host is the connection and stream
// counts, at about 140-180 KB of real memory per tab and 25-33 KB per
// circuit, and GOMEMLIMIT; the memory figure here only has to stay out of
// their way.
func relaySystemLimits(limits *rcmgr.PartialLimitConfig, scaled rcmgr.ConcreteLimitConfig) {
	streamsIn := relayMaxConns + relayCircuits + relayMaxConns/2
	streamsOut := relayCircuits + relayMaxConns/2
	// The circuit buffers are reserved at network.ReservationPriorityHigh,
	// which is refused past 204/256 of the limit, hence the scaling; 64 MiB
	// covers what else reserves memory, such as a hop message being read.
	circuitBuffers := int64(relayCircuits) * 2 * int64(relayv2.DefaultResources().BufferSize)
	memory := (int64(streamsIn+streamsOut)*yamuxStreamWindow+circuitBuffers)*256/204 + 64<<20

	limits.System.Conns = rcmgr.LimitVal(relayMaxConns)
	limits.System.ConnsInbound = rcmgr.LimitVal(relayMaxConns)
	limits.System.ConnsOutbound = rcmgr.LimitVal(relayMaxConns)
	limits.System.StreamsInbound = rcmgr.LimitVal(streamsIn)
	limits.System.StreamsOutbound = rcmgr.LimitVal(streamsOut)
	limits.System.Streams = rcmgr.LimitVal(streamsIn + streamsOut)
	limits.System.Memory = rcmgr.LimitVal64(memory)
	// Connections and streams still being set up (noise and muxer, then
	// protocol negotiation) sit in the transient scope, whose scaled
	// default is a few hundred connections and a hundred-odd streams. A
	// relay restart makes every client reconnect at once, and those arrive
	// as one burst.
	limits.Transient.Conns = rcmgr.LimitVal(relayMaxConns)
	limits.Transient.ConnsInbound = rcmgr.LimitVal(relayMaxConns)
	limits.Transient.ConnsOutbound = rcmgr.LimitVal(relayMaxConns)
	limits.Transient.StreamsInbound = rcmgr.LimitVal(relayMaxConns / 2)
	limits.Transient.StreamsOutbound = rcmgr.LimitVal(relayMaxConns / 2)
	limits.Transient.Streams = rcmgr.LimitVal(relayMaxConns)
	// One peer at its limits: maxStreamsPerPeer rendezvous streams (tabs
	// sharing a peerId), relayCircuitsPerPeer circuits each way, and room
	// for the short-lived ones. The scaled default is 64 MiB on a 1 GB host,
	// short of that.
	perPeer := int64(maxStreamsPerPeer+2*relayCircuitsPerPeer+32) * yamuxStreamWindow
	if scaledPeer := scaled.ToPartialLimitConfig().PeerDefault.Memory; int64(scaledPeer) < perPeer {
		limits.PeerDefault.Memory = rcmgr.LimitVal64(perPeer)
	}
	// Every tab holds one rendezvous stream, so the protocol's default share,
	// a few hundred streams on a small host, refused tabs long before the
	// connection ceiling.
	if limits.Protocol == nil {
		limits.Protocol = map[protocol.ID]rcmgr.ResourceLimits{}
	}
	limits.Protocol[RendezvousProtocol] = rcmgr.ResourceLimits{
		StreamsInbound: rcmgr.LimitVal(2 * relayMaxConns),
		Streams:        rcmgr.LimitVal(2 * relayMaxConns),
	}
}

// newResourceManagerFrom is newResourceManager on the scaled defaults of a
// given host, so a test can build the 2 GB VPS the relay runs on.
func newResourceManagerFrom(scaled rcmgr.ConcreteLimitConfig) (network.ResourceManager, error) {
	// EVERY browser reaches this process from a single source IP - Traefik's,
	// on the docker network - because the compose routes relay.<domain>
	// through it and nothing forwards the real client address.
	//
	// go-libp2p's DEFAULT resource manager caps concurrent connections at 8
	// per IPv4 /32 and new connections at 0.2/s (burst 16), exempting only
	// loopback. Behind a proxy those are not per-user limits protecting the
	// host: they are a GLOBAL ceiling of 8 live peers for the whole service,
	// refilling one every five seconds. Past it, connections are rejected at
	// accept - which is exactly the intermittent
	// "WebSocket connection to wss://relay... failed" users hit, and why
	// device sync (the one feature that opens a SECOND libp2p node per
	// device, doubling the count) tripped it first.
	//
	// So a proxy's address (proxyPrefixLimits) is held only to the global
	// ceilings, and a public address - a client the relay really sees - to
	// maxConnsPerAddr and a connection rate. The global ceilings are
	// relaySystemLimits, sized from relayMaxConns.
	//
	// Behind Traefik the per-address limits never apply, because libp2p
	// sees only Traefik: they would need the client's address carried to
	// this listener (PROXY protocol on a TCP router, which this listener
	// does not parse) or the listener exposed directly. See deploy/README.md.
	proxyV4, proxyV6 := proxyPrefixLimits()
	// File descriptors and the per-peer and per-protocol defaults keep the
	// scaled values, apart from what relaySystemLimits has to raise.
	limits := scaled.ToPartialLimitConfig()
	relaySystemLimits(&limits, scaled)
	relayCircuitLimits(&limits)

	// New connections a second from one public source. A proxy prefix is
	// listed with the zero Limit, which is no rate limit at all.
	proxyRates := make([]rate.PrefixLimit, 0, len(proxyV4)+len(proxyV6))
	for _, l := range append(append([]rcmgr.NetworkPrefixLimit{}, proxyV4...), proxyV6...) {
		proxyRates = append(proxyRates, rate.PrefixLimit{Prefix: l.Network})
	}
	connRate := &rate.Limiter{
		NetworkPrefixLimits: proxyRates,
		SubnetRateLimiter: rate.SubnetLimiter{
			IPv4SubnetLimits: []rate.SubnetLimit{
				{PrefixLength: 32, Limit: rate.Limit{RPS: newConnsPerAddrRPS, Burst: maxConnsPerAddr}},
			},
			IPv6SubnetLimits: []rate.SubnetLimit{
				{PrefixLength: 64, Limit: rate.Limit{RPS: newConnsPerAddrRPS, Burst: maxConnsPerAddr}},
				{PrefixLength: 48, Limit: rate.Limit{RPS: newConnsPerAddrRPS * ipv6AggregateFactor, Burst: maxConnsPerAggregate}},
			},
			GracePeriod: time.Minute,
		},
	}

	return rcmgr.NewResourceManager(
		rcmgr.NewFixedLimiter(limits.Build(scaled)),
		rcmgr.WithNetworkPrefixLimit(proxyV4, proxyV6),
		rcmgr.WithLimitPerSubnet(
			[]rcmgr.ConnLimitPerSubnet{{PrefixLength: 32, ConnCount: maxConnsPerAddr}},
			[]rcmgr.ConnLimitPerSubnet{
				{PrefixLength: 64, ConnCount: maxConnsPerAddr},
				{PrefixLength: 48, ConnCount: maxConnsPerAggregate},
			},
		),
		rcmgr.WithConnRateLimiters(connRate),
	)
}

// ── Main ──────────────────────────────────────────────────────────────────────

func main() {
	flag.Parse()

	// 0o700, not os.ModePerm: this directory holds the relay's private key
	// and every mailbox and telemetry bundle under it, and 0777 made all of
	// that writable by anything else sharing the volume.
	os.MkdirAll("/app/data", 0o700)
	priv := loadOrGenKey("/app/data/relay.key")

	connMgr, err := newConnManager()
	if err != nil {
		log.Fatalf("connection manager: %v", err)
	}

	rm, err := newResourceManager()
	if err != nil {
		log.Fatalf("resource manager: %v", err)
	}
	// Say the ceiling out loud at boot. Resource-manager rejections are logged
	// at DEBUG by go-libp2p, so when the default per-IP cap was silently
	// refusing connections the relay logs looked perfectly healthy. Run with
	// GOLOG_LOG_LEVEL=rcmgr=debug to see individual rejections.
	memLimit := "unset"
	if l := debug.SetMemoryLimit(-1); l != math.MaxInt64 {
		memLimit = fmt.Sprintf("%d MiB", l>>20)
	}
	log.Printf("[relay] connection limits: %d connections and %d circuits (RELAY_MAX_CONNS), %d per public address (%d per IPv6 /48), proxies and private ranges held only to the global ceiling; connections with no rendezvous stream trimmed past %d; GOMEMLIMIT %s",
		relayMaxConns, relayCircuits, maxConnsPerAddr, maxConnsPerAggregate, connMgrHigh, memLimit)

	// Get port from env or default to 8080
	httpPort := os.Getenv("HTTP_PORT")
	if httpPort == "" {
		httpPort = "8080"
	}

	reg := newRegistry()
	reg.protect = func(id string, on bool) {
		p, err := peer.Decode(id)
		if err != nil {
			return
		}
		if on {
			connMgr.Protect(p, rendezvousProtectTag)
		} else {
			connMgr.Unprotect(p, rendezvousProtectTag)
		}
	}
	res := relayResources()
	// Per-address reservation limits, for the addresses that are one client's
	// and not the proxy's - see relaygate.go.
	gate := newReservationGate(res.ReservationTTL)

	// libp2p WebSocket
	h, err := libp2p.New(
		libp2p.Identity(priv),
		libp2p.ListenAddrStrings(fmt.Sprintf("/ip4/0.0.0.0/tcp/%s/ws", httpPort)),
		libp2p.Security(noise.ID, noise.New),
		libp2p.Security(libp2ptls.ID, libp2ptls.New),
		libp2p.Muxer("/yamux/1.0.0", yamux.DefaultTransport),
		libp2p.Transport(websocket.New),
		libp2p.ConnectionManager(connMgr),
		libp2p.ResourceManager(rm),
		libp2p.ForceReachabilityPublic(),
		libp2p.EnableRelay(),
		libp2p.EnableRelayService(
			relayv2.WithResources(res),
			// No per-circuit duration or byte limit - see the note on
			// unlimited circuits. What bounds circuits is relayCircuitLimits.
			relayv2.WithInfiniteLimits(),
			relayv2.WithACL(gate),
		),
		libp2p.EnableHolePunching(),
		libp2p.EnableNATService(),
	)
	if err != nil {
		log.Fatal(err)
	}

	h.SetStreamHandler(RendezvousProtocol, reg.handleStream)
	relaySelfPeerId = h.ID().String()

	// Before the API answers anything: a hostname in TRUSTED_PROXY_CIDRS has
	// to be resolved first, or the first requests after a restart are all
	// keyed on the proxy itself.
	startTrustedProxyResolver()

	// HTTP server for OG and Klipy endpoints (run on separate internal port)
	apiPort := "8081"
	go func() {
		mux := http.NewServeMux()
		mux.HandleFunc("/og", getOnly(handleOgPreview))
		// the frontend fetches /og/preview (path inherited from the old signal server)
		mux.HandleFunc("/og/preview", getOnly(handleOgPreview))
		mux.HandleFunc("/klipy/search", getOnly(handleKlipySearch))
		mux.HandleFunc("/klipy/trending", getOnly(handleKlipyTrending))
		mux.HandleFunc("/turn-credentials", getOnly(handleTurnCredentials))
		registerInviteEndpoints(mux)
		mux.HandleFunc("/plugin-proxy", getOnly(handlePluginProxy))
		mux.HandleFunc("/plugin-stream", getOnly(handlePluginStream))
		mux.HandleFunc("/mailbox/deposit", handleMailboxDeposit)
		mux.HandleFunc("/mailbox/collect", handleMailboxCollect)
		mux.HandleFunc("/mailbox/ack", handleMailboxAck)
		startMailboxSweeper()
		mux.HandleFunc("/push/config", getOnly(handlePushConfig))
		mux.HandleFunc("/push/subscribe", handlePushSubscribe)
		mux.HandleFunc("/push/unsubscribe", handlePushUnsubscribe)
		startPushWorker()
		mux.HandleFunc("/telemetry", postOnly(handleTelemetryIngest(reg)))
		mux.HandleFunc("/telemetry/list", handleTelemetryList)
		mux.HandleFunc("/telemetry/get", handleTelemetryGet)
		startTelemetrySweeper()
		// Internal only - no edge routes it (peerid.go).
		mux.HandleFunc("/peer-id", getOnly(handlePeerID))
		log.Printf("[http] Starting API server on port %s", apiPort)
		server := &http.Server{
			Addr:              ":" + apiPort,
			Handler:           mux,
			ReadHeaderTimeout: 5 * time.Second,
			ReadTimeout:       15 * time.Second,
			WriteTimeout:      15 * time.Second,
			IdleTimeout:       30 * time.Second,
		}
		if err := server.ListenAndServe(); err != nil {
			// A bind failure used to leave this goroutine exit quietly
			// while libp2p kept serving: the rendezvous registry looked
			// healthy while /turn-credentials, /invite, /og and /mailbox
			// were all gone, and every relayed peer stopped connecting with
			// no logged reason (relay-audit.md finding 10). Fatalf so
			// `restart: unless-stopped` brings the whole process back.
			log.Fatalf("[http] API server error: %v", err)
		}
	}()

	// Clean up on libp2p disconnect (belt + suspenders with stream close)
	h.Network().Notify(&network.NotifyBundle{
		ConnectedF: func(_ network.Network, c network.Conn) {
			// Deliberately NOT closing the peer's older connections here. Two
			// tabs of the app share one peerId (the device key lives in
			// localStorage), so "older connection from the same peer" cannot
			// be told apart from "the user's other tab" - closing it makes
			// live tabs kill each other's relay connection in a permanent
			// flap loop. Stale circuits from reloads are handled client-side
			// instead: streams are ping-confirmed before use and unanswered
			// connections are dropped there.
			lifecycleLogf("[peer] connect %s", short(c.RemotePeer().String()))
		},
		DisconnectedF: func(n network.Network, c network.Conn) {
			peerId := c.RemotePeer()
			// A peer that reconnected on a fresh connection is still Connected -
			// don't let this old connection's teardown evict the new session.
			// Only clean up when the peer is genuinely gone. (handleStream's
			// stream-close path is the authoritative cleanup.)
			if n.Connectedness(peerId) == network.Connected {
				return
			}
			lifecycleLogf("[peer] disconnect %s", short(peerId.String()))
			// The relay drops the peer's reservation at this same moment.
			gate.forget(peerId)
			reg.disconnectPeer(peerId.String())
		},
	})

	printAddrs(h)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	<-ctx.Done()

	h.Close()
}

func short(peerId string) string {
	if len(peerId) > 8 {
		return peerId[len(peerId)-8:]
	}
	return peerId
}

func loadOrGenKey(path string) crypto.PrivKey {
	data, err := os.ReadFile(path)
	if err == nil {
		priv, err := crypto.UnmarshalPrivateKey(data)
		if err == nil {
			return priv
		}
	}

	priv, _, err := crypto.GenerateEd25519Key(rand.Reader)
	if err != nil {
		log.Fatal(err)
	}
	data, err = crypto.MarshalPrivateKey(priv)
	if err != nil {
		log.Fatal(err)
	}
	if err = os.WriteFile(path, data, 0600); err != nil {
		log.Fatal(err)
	}
	return priv
}

func printAddrs(h host.Host) {
	log.Printf("PeerID: %s", h.ID())
	for _, ma := range h.Addrs() {
		log.Printf(" %s/p2p/%s", ma, h.ID())
	}
	// The rendezvous registry and the mailbox both live in this process's
	// own memory (registry) and on its own volume (mailbox) - see
	// deploy/README.md, "What cannot be multiplied yet". A second replica
	// would load the SAME relay.key from the shared volume and print the
	// SAME PeerID above, but hold a completely separate registry: half the
	// peers on this instance would never see the other half in their PEERS
	// reply, with nothing in either log saying why. There is no code check
	// for this - only this line.
	log.Printf("[relay] this service must run as exactly ONE replica; see deploy/README.md")
}
