package main

import (
	"fmt"
	"runtime"
	"slices"
	"testing"
	"time"

	"github.com/libp2p/go-libp2p/core/peer"
	ma "github.com/multiformats/go-multiaddr"
)

// Run with -bench ReservationFootprint -benchtime=1x -cpu=1. Keep the
// input peer IDs and addresses alive on both sides of the measurement.
func BenchmarkReservationFootprint(b *testing.B) {
	const n = 2048
	ids := make([]peer.ID, n)
	addrs := make([]ma.Multiaddr, n)
	for i := range ids {
		ids[i] = peer.ID(fmt.Sprintf("%038d", i))
		addrs[i] = ma.StringCast(fmt.Sprintf("/ip4/198.18.%d.%d/tcp/40000/ws", i/256, i%256))
	}
	live := func() int64 {
		runtime.GC()
		var stats runtime.MemStats
		runtime.ReadMemStats(&stats)
		return int64(stats.HeapAlloc)
	}
	var samples []int64
	for i := 0; i < b.N*5; i++ {
		start := live()
		g := newReservationGate(time.Hour)
		for j := range ids {
			if !g.AllowReserve(ids[j], addrs[j]) {
				b.Fatal("initial grant refused")
			}
		}
		samples = append(samples, live()-start)
		runtime.KeepAlive(g)
	}
	runtime.KeepAlive(ids)
	runtime.KeepAlive(addrs)
	slices.Sort(samples)
	b.ReportMetric(float64(samples[len(samples)/2]), "live-B/gate")
}

// Round-robin renewals of live WebSocket reservations, including address
// parsing, locking, quota checks and TTL updates.
func BenchmarkReservationRefresh(b *testing.B) {
	for _, n := range []int{2048, 8192} {
		b.Run(fmt.Sprint(n), func(b *testing.B) {
			g := newReservationGate(time.Hour)
			ids := make([]peer.ID, n)
			addrs := make([]ma.Multiaddr, n)
			for i := range ids {
				ids[i] = peer.ID(fmt.Sprintf("%038d", i))
				addrs[i] = ma.StringCast(fmt.Sprintf("/ip4/198.18.%d.%d/tcp/40000/ws", i/256, i%256))
				if !g.AllowReserve(ids[i], addrs[i]) {
					b.Fatal("initial reservation refused")
				}
			}
			if len(g.byPeer) != n {
				b.Fatal("expected public, tracked addresses")
			}
			i := 0
			for b.Loop() {
				if !g.AllowReserve(ids[i], addrs[i]) {
					b.Fatal("refresh refused")
				}
				i = (i + 1) % n
			}
		})
	}
}
