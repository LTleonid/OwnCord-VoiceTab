/**
 * Soundboard audio player — fetches and plays `soundboard_played` clips with
 * zero click cooldown (capped at 8 overlapping <audio> elements per sender),
 * honoring per-user Mute Soundboard, deafen, master soundboard volume, global
 * output volume, output device sink, channel membership, and session resets.
 */

import { Disposable } from "@lib/disposable";
import { setOwnedTimeout } from "@lib/dom";
import { createLogger } from "@lib/logger";
import { registerSessionReset } from "@lib/net/sessionRegistry";
import { loadPref, onPrefChange } from "@lib/prefs/preferences";
import type { SoundboardPlayedPayload } from "@lib/types";
import {
  clampPercent,
  getSoundboardVolume,
  getUserSoundboardMute,
  onSoundboardVolumeChange,
  onUserSoundboardMuteChange,
} from "@lib/voice/audioVolumePrefs";
import {
  setSoundboardPlaying,
  clearSoundboardPlaying,
  type PlayingSoundboardClip,
} from "@stores/soundboard.store";
import { voiceStore, type VoiceUser } from "@stores/voice.store";
import { fetchMediaAsObjectUrl } from "../messaging/content/attachmentMedia";
import { resolveServerUrl } from "../messaging/content/attachmentUrls";

const log = createLogger("soundboardPlayer");

/** Max simultaneous active clips per sender (stops oldest when exceeded). */
const MAX_CONCURRENT_PER_USER = 8;
/** Fallback ceiling in case a browser/test audio element never fires ended. */
const FALLBACK_END_PAD_MS = 5000;
const FALLBACK_MAX_MS = 20_000;

interface ActivePlayback {
  readonly userId: number;
  readonly clip: PlayingSoundboardClip;
  readonly clipVolume: number;
  readonly scope: Disposable;
  audio: HTMLAudioElement | null;
  stopped: boolean;
}

const activeByUser = new Map<number, ActivePlayback[]>();
let watchers: Disposable | null = null;
let trackedChannelId: number | null = null;
let trackedUsers: ReadonlyMap<number, VoiceUser> | undefined;

/** Compute final <audio>.volume clamped to [0, 1]. */
export function computeSoundboardVolume(clipVolume: number): number {
  const safeClip = Number.isFinite(clipVolume) ? Math.max(0, Math.min(100, clipVolume)) : 100;
  const master = getSoundboardVolume() / 100;
  const output = clampPercent(loadPref<number>("outputVolume", 100)) / 100;
  return Math.max(0, Math.min(1, (safeClip / 100) * master * output));
}

function applyAudioSink(audio: HTMLAudioElement): void {
  if (typeof audio.setSinkId !== "function") return;
  const deviceId = loadPref<string>("audioOutputDevice", "");
  const sinkId = deviceId === "default" ? "" : deviceId;
  audio.setSinkId(sinkId).catch((err: unknown) => {
    log.warn("Failed to set soundboard output device", err);
  });
}

function stopPlayback(entry: ActivePlayback): void {
  if (entry.stopped) return;
  entry.stopped = true;
  entry.scope.destroy();
  if (entry.audio !== null) {
    entry.audio.pause();
    entry.audio.removeAttribute("src");
    entry.audio = null;
  }
}

function syncUserBadge(userId: number): void {
  const list = activeByUser.get(userId);
  const latest = list !== undefined && list.length > 0 ? list[list.length - 1]! : undefined;
  setSoundboardPlaying(userId, latest === undefined ? null : latest.clip);
}

function teardownWatchersIfIdle(): void {
  if (activeByUser.size !== 0 || watchers === null) return;
  watchers.destroy();
  watchers = null;
}

function finishPlayback(entry: ActivePlayback): void {
  if (entry.stopped) return;
  stopPlayback(entry);
  const list = activeByUser.get(entry.userId);
  if (list !== undefined) {
    const idx = list.indexOf(entry);
    if (idx !== -1) list.splice(idx, 1);
    if (list.length === 0) activeByUser.delete(entry.userId);
  }
  syncUserBadge(entry.userId);
  teardownWatchersIfIdle();
}

/** Stop every active soundboard clip for a specific sender (e.g. Mute Soundboard or peer left). */
export function stopSoundboardForUser(userId: number): void {
  const list = activeByUser.get(userId);
  if (list === undefined) return;
  activeByUser.delete(userId);
  for (const entry of list) stopPlayback(entry);
  setSoundboardPlaying(userId, null);
  teardownWatchersIfIdle();
}

/** Stop all currently playing soundboard clips (button, deafen, channel leave, session reset). */
export function stopAllSoundboardSounds(): void {
  if (activeByUser.size === 0) {
    clearSoundboardPlaying();
    teardownWatchersIfIdle();
    return;
  }
  const all = [...activeByUser.values()].flat();
  activeByUser.clear();
  for (const entry of all) stopPlayback(entry);
  clearSoundboardPlaying();
  teardownWatchersIfIdle();
}

// app-lifetime: audio registry clears active elements on session end
void registerSessionReset("soundboard:player", stopAllSoundboardSounds, { phase: "cache" });

function syncAllVolumes(): void {
  for (const list of activeByUser.values()) {
    for (const entry of list) {
      if (entry.audio !== null && !entry.stopped) {
        entry.audio.volume = computeSoundboardVolume(entry.clipVolume);
      }
    }
  }
}

function syncAllSinks(): void {
  for (const list of activeByUser.values()) {
    for (const entry of list) {
      if (entry.audio !== null && !entry.stopped) applyAudioSink(entry.audio);
    }
  }
}

function stopDepartedUsers(
  prevUsers: ReadonlyMap<number, VoiceUser> | undefined,
  nextUsers: ReadonlyMap<number, VoiceUser> | undefined,
): void {
  if (prevUsers === undefined) return;
  for (const uid of activeByUser.keys()) {
    if (prevUsers.has(uid) && nextUsers?.has(uid) !== true) {
      stopSoundboardForUser(uid);
    }
  }
}

function ensureWatchers(): void {
  if (watchers !== null) return;
  watchers = new Disposable();

  const initial = voiceStore.getState();
  trackedChannelId = initial.currentChannelId;
  trackedUsers =
    initial.currentChannelId !== null
      ? initial.voiceUsers.get(initial.currentChannelId)
      : undefined;

  watchers.addCleanup(
    voiceStore.subscribe((state) => {
      const deafened = state.localDeafened || state.localServerDeafened === true;
      const disconnected = state.voiceStatus !== "connected" || state.currentChannelId === null;
      const channelChanged =
        trackedChannelId !== null && state.currentChannelId !== trackedChannelId;

      if (disconnected || deafened || channelChanged) {
        stopAllSoundboardSounds();
      } else if (state.currentChannelId !== null) {
        stopDepartedUsers(trackedUsers, state.voiceUsers.get(state.currentChannelId));
      }

      trackedChannelId = state.currentChannelId;
      trackedUsers =
        state.currentChannelId !== null ? state.voiceUsers.get(state.currentChannelId) : undefined;
    }),
  );

  onUserSoundboardMuteChange((userId, muted) => {
    if (muted) stopSoundboardForUser(userId);
  }, watchers.signal);
  onSoundboardVolumeChange(syncAllVolumes, watchers.signal);

  onPrefChange(
    ["outputVolume", "audioOutputDevice"],
    (key) => {
      if (key === "outputVolume") syncAllVolumes();
      else syncAllSinks();
    },
    watchers.signal,
  );
}

function canPlayForUser(channelId: number, userId: number): boolean {
  const state = voiceStore.getState();
  if (state.voiceStatus !== "connected" || state.currentChannelId !== channelId) return false;
  if (state.localDeafened || state.localServerDeafened === true) return false;
  if (getUserSoundboardMute(userId)) return false;
  return true;
}

function reserveSlot(payload: SoundboardPlayedPayload): ActivePlayback {
  const entry: ActivePlayback = {
    userId: payload.user_id,
    clip: {
      soundId: payload.sound_id,
      name: payload.name,
      emoji: typeof payload.emoji === "string" && payload.emoji !== "" ? payload.emoji : null,
    },
    clipVolume: payload.volume,
    scope: new Disposable(),
    audio: null,
    stopped: false,
  };

  let list = activeByUser.get(payload.user_id);
  if (list === undefined) {
    list = [];
    activeByUser.set(payload.user_id, list);
  }
  while (list.length >= MAX_CONCURRENT_PER_USER) {
    const oldest = list.shift();
    if (oldest !== undefined) stopPlayback(oldest);
  }
  list.push(entry);
  syncUserBadge(payload.user_id);
  return entry;
}

function startAudioPlayback(entry: ActivePlayback, blobUrl: string, durationMs: number): void {
  const audio = new Audio(blobUrl);
  entry.audio = audio;
  audio.volume = computeSoundboardVolume(entry.clipVolume);
  applyAudioSink(audio);

  const onDone = (): void => finishPlayback(entry);
  audio.addEventListener("ended", onDone, { once: true, signal: entry.scope.signal });
  audio.addEventListener("error", onDone, { once: true, signal: entry.scope.signal });

  const safeMs =
    Number.isFinite(durationMs) && durationMs > 0
      ? Math.max(durationMs + FALLBACK_END_PAD_MS, FALLBACK_MAX_MS)
      : FALLBACK_MAX_MS;
  setOwnedTimeout(entry.scope.signal, onDone, safeMs);

  void Promise.resolve(audio.play()).catch((err: unknown) => {
    log.debug("Soundboard audio play rejected", err);
    onDone();
  });
}

/** Play an incoming `soundboard_played` clip when local voice/mute state permits. */
export async function handleSoundboardPlayed(payload: SoundboardPlayedPayload): Promise<void> {
  ensureWatchers();
  if (!canPlayForUser(payload.channel_id, payload.user_id)) return;

  const resolvedUrl = resolveServerUrl(payload.url);
  if (resolvedUrl === "") return;

  const entry = reserveSlot(payload);
  const blobUrl = await fetchMediaAsObjectUrl(resolvedUrl, "audio", { userInitiated: true });

  if (entry.stopped) return;
  if (blobUrl === null || !canPlayForUser(payload.channel_id, payload.user_id)) {
    finishPlayback(entry);
    return;
  }

  startAudioPlayback(entry, blobUrl, payload.duration_ms);
}
