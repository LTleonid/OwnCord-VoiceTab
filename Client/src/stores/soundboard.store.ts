/**
 * Soundboard store — the server's soundboard clip catalog, server capability
 * flag, and active per-sender playback badges.
 *
 * Loaded once from GET /api/v1/soundboard when ready / auth_ok resume says the
 * server advertises `capabilities.soundboard`, then replaced wholesale on every
 * `soundboard_update` broadcast so deletes/edits never linger.
 *
 * Session-scoped: `clearSoundboard` resets on logout or server switch.
 */

import { createStore } from "@lib/store";
import { registerSessionReset } from "@lib/net/sessionRegistry";
import type { SoundboardSoundResponse } from "@lib/types";

export type SoundboardSound = SoundboardSoundResponse;

export interface PlayingSoundboardClip {
  readonly soundId: number;
  readonly name: string;
  readonly emoji: string | null;
}

export interface SoundboardState {
  /** The server's soundboard clips in server order. */
  readonly sounds: readonly SoundboardSound[];
  /**
   * Bumped on every write (including clear), so an in-flight GET answering a
   * superseded request can be ignored.
   */
  readonly rev: number;
  /** Whether GET or broadcast has populated the list since the last clear. */
  readonly loaded: boolean;
  /** Whether the connected server advertised `capabilities.soundboard === true`. */
  readonly supported: boolean;
  /** Most recent active soundboard clip per sender, driving live UI badges. */
  readonly playingByUser: ReadonlyMap<number, PlayingSoundboardClip>;
}

const INITIAL: SoundboardState = {
  sounds: [],
  rev: 0,
  loaded: false,
  supported: false,
  playingByUser: new Map(),
};

export const soundboardStore = createStore<SoundboardState>(INITIAL);

/** Record whether the connected server supports the soundboard capability. */
export function setSoundboardSupported(supported: boolean): void {
  soundboardStore.setState((prev) =>
    prev.supported === supported ? prev : { ...prev, supported },
  );
}

/**
 * Replace the catalog (from GET /soundboard or `soundboard_update`).
 * When `rev` is provided, skips writing if another update landed while the
 * HTTP request was in flight.
 */
export function setSoundboardSounds(list: readonly SoundboardSound[], rev?: number): void {
  const next: SoundboardSound[] = [];
  const seen = new Set<number>();
  for (const s of list) {
    if (typeof s?.id !== "number" || typeof s.name !== "string" || typeof s.url !== "string") {
      continue;
    }
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    next.push({
      id: s.id,
      name: s.name,
      emoji: typeof s.emoji === "string" && s.emoji !== "" ? s.emoji : null,
      volume: typeof s.volume === "number" && Number.isFinite(s.volume) ? s.volume : 100,
      duration_ms:
        typeof s.duration_ms === "number" && Number.isFinite(s.duration_ms) ? s.duration_ms : 0,
      url: s.url,
    });
  }
  soundboardStore.setState((prev) => {
    if (rev !== undefined && rev !== prev.rev) return prev;
    return { ...prev, sounds: next, rev: prev.rev + 1, loaded: true };
  });
}

/** Set or clear the live playing badge for a sender userId. */
export function setSoundboardPlaying(userId: number, clip: PlayingSoundboardClip | null): void {
  soundboardStore.setState((prev) => {
    const existing = prev.playingByUser.get(userId);
    if (clip === null) {
      if (existing === undefined) return prev;
      const nextMap = new Map(prev.playingByUser);
      nextMap.delete(userId);
      return { ...prev, playingByUser: nextMap };
    }
    if (
      existing !== undefined &&
      existing.soundId === clip.soundId &&
      existing.name === clip.name &&
      existing.emoji === clip.emoji
    ) {
      return prev;
    }
    const nextMap = new Map(prev.playingByUser);
    nextMap.set(userId, clip);
    return { ...prev, playingByUser: nextMap };
  });
}

/** Clear all active soundboard badges (leave channel, deafen, session reset). */
export function clearSoundboardPlaying(): void {
  soundboardStore.setState((prev) => {
    if (prev.playingByUser.size === 0) return prev;
    return { ...prev, playingByUser: new Map() };
  });
}

/** Reset soundboard catalog and capability state on logout or server switch. */
export function clearSoundboard(): void {
  soundboardStore.setState((prev) => ({
    ...INITIAL,
    playingByUser: new Map(),
    rev: prev.rev + 1,
  }));
}
void registerSessionReset("soundboard:store", clearSoundboard); // app-lifetime
