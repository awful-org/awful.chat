import { describe, it, expect } from "vitest";
import {
  MEDIA_E2EE_VERSION,
  MEDIA_KINDS,
  type MediaE2eeMode,
  type PeerMediaE2eeState,
} from "$lib/transport/media-e2ee-types";
import {
  TILE_MEDIA_NOTICE_COPY,
  tileMediaKind,
  tileMediaNotice,
  videoUnavailable,
} from "./call-media-e2ee";

const current = (failing: PeerMediaE2eeState["failing"] = []): PeerMediaE2eeState => ({
  version: MEDIA_E2EE_VERSION,
  failing,
});
const old: PeerMediaE2eeState = { version: null, failing: [] };

describe("tileMediaNotice", () => {
  const quiet: MediaE2eeMode[] = ["off", "unsupported"];

  for (const mode of quiet) {
    it(`shows nothing in "${mode}", whatever the peer`, () => {
      for (const kind of MEDIA_KINDS) {
        expect(tileMediaNotice(mode, undefined, kind)).toBeNull();
        expect(tileMediaNotice(mode, current(), kind)).toBeNull();
        expect(tileMediaNotice(mode, old, kind)).toBeNull();
        expect(tileMediaNotice(mode, { version: null, failing: [kind] }, kind)).toBeNull();
        expect(tileMediaNotice(mode, current([kind]), kind)).toBeNull();
      }
    });
  }

  describe('in "enforce"', () => {
    it("shows nothing before the peer's presence is known", () => {
      for (const kind of MEDIA_KINDS) {
        expect(tileMediaNotice("enforce", undefined, kind)).toBeNull();
      }
    });

    it("shows nothing for a current peer whose video decrypts", () => {
      for (const kind of MEDIA_KINDS) {
        expect(tileMediaNotice("enforce", current(), kind)).toBeNull();
      }
    });

    it("says a peer that announces no version needs to update, on every kind", () => {
      for (const kind of MEDIA_KINDS) {
        expect(tileMediaNotice("enforce", old, kind)).toBe("needs-update");
      }
    });

    it("says a peer announcing an older version needs to update", () => {
      expect(
        tileMediaNotice("enforce", { version: MEDIA_E2EE_VERSION - 1, failing: [] }, "camera")
      ).toBe("needs-update");
    });

    it("says a peer announcing version 0 (no encryption in its browser) needs to update", () => {
      for (const kind of MEDIA_KINDS) {
        expect(tileMediaNotice("enforce", { version: 0, failing: [] }, kind)).toBe("needs-update");
      }
    });

    it("prefers needs-update over a failing stream from an old peer", () => {
      expect(
        tileMediaNotice("enforce", { version: null, failing: ["camera"] }, "camera")
      ).toBe("needs-update");
    });

    it("says the kind that is failing can't be decrypted", () => {
      for (const kind of MEDIA_KINDS) {
        expect(tileMediaNotice("enforce", current([kind]), kind)).toBe("cannot-decrypt");
      }
    });

    it("leaves the kinds that are not failing alone", () => {
      const peer = current(["screen"]);
      expect(tileMediaNotice("enforce", peer, "camera")).toBeNull();
      expect(tileMediaNotice("enforce", peer, "screen-audio")).toBeNull();
      expect(tileMediaNotice("enforce", peer, "screen")).toBe("cannot-decrypt");
    });

    it("accepts a newer version than this build's", () => {
      expect(
        tileMediaNotice("enforce", { version: MEDIA_E2EE_VERSION + 1, failing: [] }, "camera")
      ).toBeNull();
    });
  });
});

describe("tileMediaKind", () => {
  it("maps camera tiles to the camera and share tiles to the screen", () => {
    expect(tileMediaKind("camera")).toBe("camera");
    expect(tileMediaKind("screen")).toBe("screen");
    expect(tileMediaKind("transmission")).toBe("screen");
  });
});

describe("videoUnavailable", () => {
  it('is true only in "unsupported"', () => {
    expect(videoUnavailable("unsupported")).toBe(true);
    expect(videoUnavailable("off")).toBe(false);
    expect(videoUnavailable("enforce")).toBe(false);
  });
});

describe("TILE_MEDIA_NOTICE_COPY", () => {
  it("tells the person what to do about a peer that does not send encrypted video", () => {
    const copy = TILE_MEDIA_NOTICE_COPY["needs-update"];
    expect(copy.title).toBe("Needs to update");
    expect(copy.hint).toBe("Ask them to reload the app or use an up-to-date browser");
    expect(copy.spoken).toBe(
      "Needs to update: their video can't be shown because their app doesn't send it encrypted. Ask them to reload the app or use an up-to-date browser."
    );
  });

  it("does not claim an old peer cannot see our video", () => {
    // Some peers that need to update can still decrypt ours; only their own
    // video is not shown, so the copy must not say otherwise.
    const text = `${TILE_MEDIA_NOTICE_COPY["needs-update"].hint} ${TILE_MEDIA_NOTICE_COPY["needs-update"].spoken}`;
    expect(text).not.toMatch(/neither|can't see yours|cannot see ours|each other/i);
  });

  it("uses the design's wording for a stream that fails", () => {
    expect(TILE_MEDIA_NOTICE_COPY["cannot-decrypt"].title).toBe("Can't decrypt this video");
  });
});
