package main

import "net/http"

// handlePeerID answers GET /peer-id with this relay's libp2p peerId as plain
// text.
//
// It exists so a fresh instance can start without anyone copying the peerId
// out of the relay's boot log first. The peerId comes from the key the relay
// generates on its first start, so it cannot be known before then, and every
// client needs it: the app dials /dns4/<relay>/.../p2p/<peerId> and builds
// circuit addresses on it. The standalone docker-compose.yml points the
// frontend container at this route, and its entrypoint
// (frontend/docker-entrypoint.d/40-awful-config.sh) writes the multiaddr into
// /config.json from the answer when VITE_RELAY_MULTIADDR is unset.
//
// Nothing here is secret - the same peerId is in every client's /config.json
// - and no edge routes it: Traefik sends relay.<domain> to the libp2p
// listener and only named path prefixes to this API port, so the route is
// reached on the compose network alone. It also answers only once libp2p is
// listening, which makes it the relay's health check.
func handlePeerID(w http.ResponseWriter, _ *http.Request) {
	if relaySelfPeerId == "" {
		http.Error(w, "libp2p host not started", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(relaySelfPeerId + "\n"))
}
