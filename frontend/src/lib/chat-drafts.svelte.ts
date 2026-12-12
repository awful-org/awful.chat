import { SvelteMap } from "svelte/reactivity";
import { onSessionEnd } from "./identity/lock-events";

export class ChatDraft {
  constructor(readonly roomCode: string, readonly channel: string) {}
  #text = $state("");
  #revision = 0;
  #active = true;
  #mentions = new SvelteMap<string, string>();
  #pending?: { text: string; mentions: Map<string, string> };

  get active() {
    return this.#active;
  }

  get mentions(): ReadonlyMap<string, string> {
    return this.#mentions;
  }

  setMention(name: string, did: string | null) {
    if (!this.#active) return;
    this.changed();
    if (did === null) this.#mentions.delete(name);
    else this.#mentions.set(name, did);
  }

  get text() {
    return this.#text;
  }

  set text(value: string) {
    if (!this.#active) return;
    this.changed();
    this.#text = value;
    if (!value) this.#mentions.clear();
  }

  // Even an explicit clear of an already empty composer cancels rollback.
  changed() {
    this.#revision++;
    this.#pending = undefined;
  }

  invalidate() {
    this.text = "";
    this.#active = false;
  }

  // A slow send can finish in another chat, or after the same words were
  // typed again. Only the exact edit that was submitted may be cleared.
  captureSend() {
    const revision = this.#revision;
    return () => {
      if (!this.#active || this.#revision !== revision) return false;
      this.text = "";
      return true;
    };
  }

  // Keep the rollback data on the draft, not in an async callback that can
  // outlive the session. A subsequent edit, send or lock drops it immediately.
  beginAttachmentSend() {
    const pending = { text: this.text, mentions: new Map(this.#mentions) };
    this.text = "";
    if (this.#active) this.#pending = pending;
    const revision = this.#revision;
    return (success: boolean) => this.#finishAttachment(revision, success);
  }

  #finishAttachment(revision: number, success: boolean) {
    if (!this.#active || this.#revision !== revision || !this.#pending) return false;
    const { text, mentions } = this.#pending;
    this.#pending = undefined;
    if (success) return false;
    this.text = text;
    for (const [name, did] of mentions) this.#mentions.set(name, did);
    return true;
  }
}

/** Owned by one unlocked AppView. Never write unsent text to storage. */
export class ChatDrafts {
  #rooms = new Map<string, Map<string, ChatDraft>>();

  forChat(roomCode: string, channel = "") {
    let channels = this.#rooms.get(roomCode);
    if (!channels) {
      channels = new Map();
      this.#rooms.set(roomCode, channels);
    }
    let draft = channels.get(channel);
    if (!draft) {
      draft = new ChatDraft(roomCode, channel);
      channels.set(channel, draft);
    }
    return draft;
  }

  forget(roomCode: string) {
    for (const draft of this.#rooms.get(roomCode)?.values() ?? []) draft.invalidate();
    this.#rooms.delete(roomCode);
  }

  clear() {
    for (const room of this.#rooms.keys()) this.forget(room);
  }
}

/** A lock and a direct session replacement both revoke outstanding callbacks. */
export class DraftSession {
  current = $state.raw(new ChatDrafts());

  watch(onEnd: () => void) {
    const unsubscribe = onSessionEnd(() => {
      this.current.clear();
      this.current = new ChatDrafts();
      onEnd();
    });
    return () => {
      unsubscribe();
      this.current.clear();
    };
  }
}
