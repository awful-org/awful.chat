package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestPeerIDAnswersWithTheHostID(t *testing.T) {
	prev := relaySelfPeerId
	t.Cleanup(func() { relaySelfPeerId = prev })

	relaySelfPeerId = ""
	rec := httptest.NewRecorder()
	getOnly(handlePeerID)(rec, httptest.NewRequest(http.MethodGet, "/peer-id", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("before libp2p starts: got %d, want 503", rec.Code)
	}

	relaySelfPeerId = "12D3KooWExamplePeerIdForTheRelayTestOnly"
	rec = httptest.NewRecorder()
	getOnly(handlePeerID)(rec, httptest.NewRequest(http.MethodGet, "/peer-id", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("got %d, want 200", rec.Code)
	}
	if got := rec.Body.String(); got != relaySelfPeerId+"\n" {
		t.Fatalf("body %q, want the peerId and a newline", got)
	}

	rec = httptest.NewRecorder()
	getOnly(handlePeerID)(rec, httptest.NewRequest(http.MethodPost, "/peer-id", nil))
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST: got %d, want 405", rec.Code)
	}
}
