import type { NoiseEngine } from "./audio-prefs";
import type { MicProblem } from "./call-error";

export interface TransportEvents {
  connect: (peerId: string) => void;
  disconnect: (peerId: string) => void;
  message: (peerId: string, data: Uint8Array, room: string | null) => void;
  /**
   * The relay told us who is registered in a room (its PEERS reply, or a
   * PEER_JOINED). Membership is what gates telling a peer that a room exists,
   * so this is the moment history can be reconciled with them.
   */
  roomPeers: (room: string, peerIds: string[]) => void;
  status: (status: TransportStatus) => void;
  /**
   * A peer's path changed between a relay circuit and a direct connection.
   *
   * The transport knows this the moment it happens, but the UI could not:
   * isRelayed() looks inside a plain Set, so a template that calls it renders
   * a snapshot and never hears about an upgrade. This event is what turns
   * that into reactive state.
   */
  relayChanged: (peerId: string, relayed: boolean) => void;
  /**
   * A peer's outbound stream has proof the far side is reading it - the
   * first pong on THIS stream, not merely a connection reporting "open".
   * connectedPeers (and the peers this mirrors into) never gated on this,
   * so a link that connects but carries nothing rendered exactly like a
   * working one. streamLost fires when that proof is withdrawn: the
   * stream is torn down, reset, or never confirms.
   *
   * Both carry the FULL peer id, like every other peer-naming event here.
   */
  streamProven: (peerId: string) => void;
  streamLost: (peerId: string) => void;
}

/**
 * Transient banners. `peerId`, where present, is always the FULL peer id -
 * `message` may shorten it for a human, but UI code matches a peer by
 * `peerId`, and a sliced id cannot address one.
 */
export type TransportStatus =
  | { type: "app-warning"; message: string }
  | { type: "relay-connected"; message: string }
  | { type: "relay-disconnected"; message: string }
  | { type: "relay-dial-retry"; message: string }
  | { type: "relay-dial-failed"; message: string }
  | { type: "relay-reconnect-failed"; message: string }
  | { type: "relay-reconnecting"; message: string }
  | { type: "stream-open-failed"; peerId: string; message: string; err?: string }
  | { type: "rendezvous-failed"; message: string }
  | { type: "rendezvous-reconnecting"; message: string }
  | { type: "reservation-timeout"; message: string }
  /**
   * A relay RECONNECT re-dialled fine but could not re-reserve a circuit.
   * The socket is up and nobody can reach us through it, so the app treats
   * this as disconnected and rebuilds the node - which is the only thing
   * that clears libp2p's poisoned relay filter for this peer.
   */
  | { type: "relay-reservation-failed"; message: string }
  /**
   * getUserMedia failed, so this call is listen-only. Paired with
   * "mic-available", which fires whenever a later mic start succeeds - the
   * flag has to be withdrawn as well as raised.
   */
  | { type: "mic-unavailable"; message: string; problem: MicProblem }
  | { type: "mic-available"; message: string }
  | { type: "voice-dial-failed"; peerId: string; message: string }
  | { type: "voice-peer-left"; peerId: string; message: string }
  | { type: "peer-dial-failed"; peerId: string; message: string }
  | { type: "voice-connection-failed"; peerId: string; message: string }
  | {
      type: "voice-ice-connected";
      peerId: string;
      relayed: boolean;
      message: string;
    }
  | { type: "voice-degraded"; peerId: string; message: string };

export interface PeerTransport {
  connect(privateKeyBytes?: Uint8Array | null): Promise<void>;
  disconnect(): void | Promise<void>;
  joinRoom(roomCode: string): void;
  leaveRoom(roomCode: string): void;
  rooms(): string[];
  /** Resolves true if the frame was handed to an open stream, false on failure. */
  send(peerId: string, data: Uint8Array): Promise<boolean>;
  broadcast(data: Uint8Array, roomCode: string): Promise<void>;
  on<K extends keyof TransportEvents>(
    event: K,
    handler: TransportEvents[K]
  ): void;
  off<K extends keyof TransportEvents>(
    event: K,
    handler: TransportEvents[K]
  ): void;
  peers(): string[];
  selfId(): string;
  isRelayed(peerId: string): boolean;
  /**
   * Round-trip time to a peer in milliseconds, or null when it did not
   * answer within the timeout. Null means loss, never "very slow".
   */
  measureRtt(peerId: string, timeoutMs?: number): Promise<number | null>;
  /** One NTP-style clock probe (t1 = t2, the pong is inline); null on loss
   *  or a peer whose build predates clocked pongs. */
  measureClock(
    peerId: string,
    timeoutMs?: number
  ): Promise<{ t0: number; t1: number; t2: number; t3: number } | null>;
}

export interface VoiceEvents {
  /**
   * The noise suppression now in use, why when it is a fallback, and whether
   * that is because a model cannot run on this device at all.
   */
  processingChanged: (
    engine: NoiseEngine | "browser",
    reason?: string,
    unsupported?: boolean
  ) => void;
  /** The mic is waiting on a noise-suppression model to load (true), or no longer is. */
  processingLoading: (loading: boolean) => void;
  trackAdded: (peerId: string, track: MediaStreamTrack) => void;
  trackRemoved: (peerId: string) => void;
  peerJoined: (peerId: string) => void;
  peerLeft: (peerId: string) => void;
  deviceChanged: (kind: "input" | "output", deviceId: string) => void;
  error: (err: Error) => void;
  status: (status: TransportStatus) => void;
  /** A peer's voice link entered (true) or left (false) "connected". */
  linkState: (peerId: string, connected: boolean) => void;
}

/**
 * P2P audio - piggybacks on SimplePeer connections.
 * No SFU - fully private.
 * Implemented by SimplePeerVoice.
 */
export interface VoiceTransport {
  // lifecycle
  join(roomCode: string): Promise<void>;
  leave(): void;

  // mute - disables track, connection stays warm
  mute(): void;
  unmute(): void;
  isMuted(): boolean;

  // input device
  setInputDevice(deviceId: string): Promise<void>;
  getInputDevices(): Promise<MediaDeviceInfo[]>;
  getActiveInputDevice(): string | null;

  // input gain - 0.0 to 2.0, 1.0 = unity, >1.0 = boost
  setInputGain(gain: number): void;
  getInputGain(): number;

  // output device - routes remote audio to specific speaker
  setOutputDevice(deviceId: string): Promise<void>;
  getOutputDevices(): Promise<MediaDeviceInfo[]>;
  getActiveOutputDevice(): string | null;

  // output volume - 0.0 to 2.0, 1.0 = unity, >1.0 = boost via Web Audio
  setOutputVolume(volume: number): void;
  getOutputVolume(): number;

  // audio a local recorder/transcriber may tap: "self" plus one entry per
  // audible peer; every stream is a clone the caller owns (and stops)
  captureStreams(): { id: string; stream: MediaStream }[];

  // intentional local sounds mixed after microphone processing
  playCallAudio(
    blob: Blob,
    options?: { volume?: number; owner?: string }
  ): Promise<{ id: string; durationMs: number }>;
  /** No filter stops everything (a host action - deafen, teardown). An
   * `owner` scopes to that owner's sounds; an `id` with `owner` stops one
   * sound only if that owner started it. */
  stopCallAudio(filter?: { id?: string; owner?: string }): void;

  // events
  on<K extends keyof VoiceEvents>(event: K, handler: VoiceEvents[K]): void;
  off<K extends keyof VoiceEvents>(event: K, handler: VoiceEvents[K]): void;

  // introspection
  /** Peers whose audio track has arrived. That happens at offer/answer,
   *  BEFORE ICE connects, so it is proof of presence, not of a working link. */
  activePeers(): string[];
}

export type VideoSource = "camera" | "screen";

/**
 * User-facing SFU failure banners. They live HERE, not in mediasoup.ts,
 * because that module is dynamically imported to stay out of the boot
 * bundle - and the healed-handler must compare against them without
 * pulling the whole SFU client in.
 */
export const SFU_UNREACHABLE =
  "Video server unreachable - voice still works, retrying in the background";
export const SFU_PUBLISH_UNAVAILABLE =
  "The video server is unavailable - camera and screen share are off until it is back";

export interface VideoEvents {
  trackAdded: (
    peerId: string,
    track: MediaStreamTrack,
    source: VideoSource
  ) => void;
  /** `kind` distinguishes which underlying track ended - a peer can lose
   *  camera or screen independently while the other keeps flowing. */
  trackRemoved: (
    peerId: string,
    source: VideoSource,
    kind: "audio" | "video"
  ) => void;
  peerJoined: (peerId: string) => void;
  peerLeft: (peerId: string) => void;
  /** Fired once when getStats sees 2 consecutive stalled samples on a
   *  consumer, right before it is closed and re-consumed. A later
   *  trackAdded for the same peer/source is the recovery signal - there is
   *  no separate "recovered" event. */
  trackStalled: (peerId: string, source: VideoSource) => void;
  /** Fired when a remote peer starts a screen-share transmission (opt-in: not auto-consumed).
   *  `again` when it is no new share, only one the app has to show again. */
  transmissionAvailable: (peerId: string, producerId: string, again?: boolean) => void;
  /** A watched screen video landed, including after automatic recovery. */
  transmissionRestored: (peerId: string, producerId: string) => void;
  /** Fired when a remote peer's transmission ends (they stopped sharing or left). */
  transmissionEnded: (peerId: string) => void;
  /** A share went with somebody's lost session: nothing to show or watch now.
   *  Should it come back, transmissionRestored or transmissionAvailable says so. */
  transmissionInterrupted: (peerId: string) => void;
  /** Fired when output volume changes (0.0 to 1.0). */
  outputVolumeChanged: (volume: number) => void;
  /** Fired when a full SFU handshake completes - any "unreachable,
   *  retrying" banner on screen is stale from this moment. */
  healed: () => void;
  /** Fired when someone starts watching your screen share transmission. */
  transmissionWatched: (peerId: string) => void;
  /** Fired when someone stops watching your screen share transmission. */
  transmissionWatchEnded: (peerId: string) => void;
  error: (err: Error) => void;
}

/**
 * SFU video - routes video through mediasoup server.
 * Connects directly to the SFU via its own WebSocket (VITE_SFU_URL).
 * Implemented by MediasoupVideo.
 *
 * Audio stays p2p via VoiceTransport.
 *
 * Screen shares are opt-in transmissions:
 *   - Remote screen-share producers emit `transmissionAvailable` instead of auto-consuming.
 *   - Call `watchTransmission(peerId, producerId)` to start consuming.
 *   - Call `stopWatchingTransmission(peerId)` to stop.
 *   - Max 1 transmission watched simultaneously (enforced by the caller).
 */
export interface VideoTransport {
  /** `voiceChannel` picks the SFU room: each voice channel has its own. */
  join(roomCode: string, peerId: string, voiceChannel?: string): Promise<void>;
  leave(): void;
  /** If `stream` is provided, publish it directly (avoids a second getUserMedia call). */
  startCamera(stream?: MediaStream): Promise<void>;
  stopCamera(): void;
  /**
   * Publish an already-captured share. Capture lives in call.svelte, which
   * owns the picker options and the audio echo verdict; `encoding` caps the
   * video sender to match the quality the capture was made with.
   */
  startScreenShare(
    stream: MediaStream,
    encoding?: RTCRtpEncodingParameters
  ): Promise<void>;
  stopScreenShare(): void;

  /** Start consuming a pending transmission from a remote peer. */
  watchTransmission(peerId: string, producerId: string): Promise<void>;
  /** Stop consuming the transmission from a remote peer (closes screen consumer). */
  stopWatchingTransmission(peerId: string): string | null;
  /** Returns all pending (not yet watched) transmissions: peerId → producerId. */
  getPendingTransmissions(): Map<string, string>;

  on<K extends keyof VideoEvents>(event: K, handler: VideoEvents[K]): void;
  off<K extends keyof VideoEvents>(event: K, handler: VideoEvents[K]): void;
  activePeers(): string[];
  /** How many OTHER peers the SFU room held at last join - a primitive for
   *  cross-checking SFU room membership against the libp2p call roster. */
  roomPeerCount(): number;
}

export type FileTransferStatus =
  | "pending"
  | "seeding"
  | "downloading"
  | "complete"
  | "failed";

export interface FileDescriptor {
  encryption?: import('../room-security/file-crypto').EncryptedFileDescriptor;
  infoHash: string;
  filename: string;
  mimeType: string;
  size: number;
  /**
   * Intrinsic pixel size, when the sender could measure it. Optional because
   * an older sender does not send it and because not everything is an image;
   * both cases render the way they always did. Untrusted on arrival - see
   * isSaneDimension.
   */
  width?: number;
  height?: number;
}

export interface FileTransferSnapshot extends FileDescriptor {
  status: FileTransferStatus;
  progress: number;
  /** Network bytes arrived; authenticating and committing encrypted storage. */
  finishing?: boolean;
  done: boolean;
  seeding: boolean;
  peers: number;
  seeders: number;
  blobURL?: string;
  error?: string;
}

export type FileSignalEnvelope =
  | {
      kind: "file-seeder";
      file: FileDescriptor;
    }
  | {
      kind: "file-wt-signal";
      infoHash: string;
      signal: unknown;
      /** Offer only: accept a single verified piece over an existing direct channel. */
      wantPiece?: boolean;
      /** Separate, session-bound response. Never route this over a relay circuit. */
      piece?: string;
      /**
       * Which dial this signal belongs to, chosen by the side that dialled
       * (webtorrent.ts). Optional: older clients send none, and are handled
       * the way they always were.
       */
      session?: string;
    };

export interface FileTransferEvents {
  signal: (peerId: string, envelope: FileSignalEnvelope) => void;
  transfer: (snapshot: FileTransferSnapshot) => void;
  /** `restored`: read back from this device's own storage, not fetched. */
  downloaded: (infoHash: string, blob: Blob, restored?: boolean) => void;
}

export interface FileTransferTransport {
  seedFiles(files: File[]): Promise<FileDescriptor[]>;
  registerSeeder(file: FileDescriptor, seederPeerId: string): void;
  /** `retry`: the user asked, so per-pair give-up state is forgotten first. */
  ensureDownload(file: FileDescriptor, opts?: { retry?: boolean }): void;
  handleSignal(fromPeerId: string, envelope: FileSignalEnvelope): void;
  onPeerConnect(peerId: string): void;
  onPeerDisconnect(peerId: string): void;
  getTransfer(infoHash: string): FileTransferSnapshot | undefined;
  getTransfers(): FileTransferSnapshot[];
  on<K extends keyof FileTransferEvents>(
    event: K,
    handler: FileTransferEvents[K]
  ): void;
  off<K extends keyof FileTransferEvents>(
    event: K,
    handler: FileTransferEvents[K]
  ): void;
  destroy(): void;
}
