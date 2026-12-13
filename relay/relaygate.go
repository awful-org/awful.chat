package main

// Per-address circuit-relay reservation limits that know about proxies.
//
// A reservation is how a browser becomes dialable at all - it cannot
// listen - and there are MaxReservations (relayMaxConns) of them for the
// whole relay. go-libp2p's own per-IP and per-ASN reservation caps cannot
// tell a proxy from a client, so relayResources has to lift them to the
// global ceiling: behind Traefik every browser shares one address, and a
// per-IP cap there is a cap on the whole service. Lifted, though, nothing
// stopped about 512 free peerIds from one host holding every reservation,
// leaving every new browser undialable.
//
// reservationGate is the per-address cap that can tell the two apart. It
// applies to connections from a public address - the relay really is
// seeing a client - and waves through a proxy-class one (isProxyClassAddr),
// where the global ceiling stays the only bound. It is a relayv2 ACL, so it
// runs before the relay's own accounting and never touches circuits:
// AllowConnect always says yes, for the reasons in the note on the circuit
// ACL in main.go.

import (
	"container/list"
	"net/netip"
	"sync"
	"time"

	"github.com/libp2p/go-libp2p/core/peer"
	ma "github.com/multiformats/go-multiaddr"
	manet "github.com/multiformats/go-multiaddr/net"
)

const (
	// Reservations one public address (an IPv4 address or IPv6 /64) may hold
	// at once. A reservation is one per peerId, and a person's browser holds
	// one or two (a second libp2p node while device sync runs), so 32 is a
	// household or small office behind one NAT, and one address can take at
	// most 1/16 of the relay's reservations instead of all of them.
	maxReservationsPerAddr = 32
	// Reservations one IPv6 /48 may hold across all its /64s.
	maxReservationsPerAggregate = maxReservationsPerAddr * ipv6AggregateFactor
)

type gateEntry struct {
	id      peer.ID
	addr    netip.Addr
	expires time.Time
}

type reservationGate struct {
	mu     sync.Mutex
	ttl    time.Duration
	byPeer map[peer.ID]*list.Element
	expiry list.List // *gateEntry, earliest expiry first
	counts map[string]int
	now    func() time.Time
}

// newReservationGate tracks reservations for ttl after each grant or
// refresh - the relay's own ReservationTTL, so an entry lapses exactly when
// the reservation it stands for would - and until the peer disconnects,
// which is when the relay drops the reservation itself.
func newReservationGate(ttl time.Duration) *reservationGate {
	return &reservationGate{
		ttl:    ttl,
		byPeer: map[peer.ID]*list.Element{},
		counts: map[string]int{},
		now:    time.Now,
	}
}

// AllowReserve admits a reservation, or its refresh, if the address it came
// from is under its share. A refused peer gets RESERVATION_REFUSED from the
// relay, the answer it already handles for a full relay.
func (g *reservationGate) AllowReserve(p peer.ID, a ma.Multiaddr) bool {
	ip, err := manet.ToIP(a)
	if err != nil {
		// No address to budget; the relay's own constraints refuse these.
		return true
	}
	addr, _ := netip.AddrFromSlice(ip)
	addr = addr.Unmap()

	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	g.expireLocked(now)

	if isProxyClassAddr(addr) {
		// The peer may have moved from a public address to the proxy; it
		// holds nothing against that address any more.
		g.dropLocked(p)
		return true
	}
	if elem := g.byPeer[p]; elem != nil {
		e := elem.Value.(*gateEntry)
		if e.addr == addr {
			e.expires = now.Add(g.ttl)
			g.expiry.MoveToBack(elem)
			return true
		}
		// Release the old share before checking the new address, even
		// when both addresses draw from the same IPv6 aggregate.
		g.dropLocked(p)
	}
	own, agg := clientBuckets(addr.String())
	if g.counts[own] >= maxReservationsPerAddr || (agg != "" && g.counts[agg] >= maxReservationsPerAggregate) {
		return false
	}
	g.counts[own]++
	if agg != "" {
		g.counts[agg]++
	}
	g.byPeer[p] = g.expiry.PushBack(&gateEntry{id: p, addr: addr, expires: now.Add(g.ttl)})
	return true
}

// AllowConnect never refuses: see the note on the circuit ACL in main.go.
func (g *reservationGate) AllowConnect(peer.ID, ma.Multiaddr, peer.ID) bool {
	return true
}

// forget releases a peer's reservation once it has no connection left,
// which is when the relay drops the reservation too.
func (g *reservationGate) forget(p peer.ID) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.dropLocked(p)
}

func (g *reservationGate) dropLocked(p peer.ID) {
	elem, ok := g.byPeer[p]
	if !ok {
		return
	}
	delete(g.byPeer, p)
	e := g.expiry.Remove(elem).(*gateEntry)
	// Rebuild the keys once on release rather than retaining a second
	// representation of every address throughout the reservation.
	own, agg := clientBuckets(e.addr.String())
	for _, k := range [...]string{own, agg} {
		if k == "" {
			continue
		}
		if g.counts[k]--; g.counts[k] <= 0 {
			delete(g.counts, k)
		}
	}
}

// Every grant and refresh uses the same TTL and samples the monotonic
// clock under mu, so the first live entry ends the sweep.
func (g *reservationGate) expireLocked(now time.Time) {
	for g.expiry.Len() > 0 {
		e := g.expiry.Front().Value.(*gateEntry)
		if !now.After(e.expires) {
			return
		}
		g.dropLocked(e.id)
	}
}
