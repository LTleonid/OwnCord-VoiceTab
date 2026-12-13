import { describe, it, expect, beforeEach } from "vitest";
import {
  soundboardStore,
  setSoundboardSupported,
  setSoundboardSounds,
  setSoundboardPlaying,
  clearSoundboardPlaying,
  clearSoundboard,
} from "../../src/stores/soundboard.store";
import { runSessionResets } from "../../src/lib/net/sessionRegistry";

const horn = {
  id: 1,
  name: "Airhorn",
  emoji: "📣",
  volume: 85,
  duration_ms: 1200,
  url: "/api/v1/soundboard/1/audio",
};
const clap = {
  id: 2,
  name: "Clap",
  emoji: null,
  volume: 100,
  duration_ms: 800,
  url: "/api/v1/soundboard/2/audio",
};

describe("soundboard store", () => {
  beforeEach(() => {
    clearSoundboard();
    soundboardStore.flush();
  });

  it("starts empty, unsupported, not loaded, and with no playing clips", () => {
    const s = soundboardStore.getState();
    expect(s.sounds).toEqual([]);
    expect(s.loaded).toBe(false);
    expect(s.supported).toBe(false);
    expect(s.playingByUser.size).toBe(0);
  });

  it("toggles supported flag", () => {
    setSoundboardSupported(true);
    soundboardStore.flush();
    expect(soundboardStore.getState().supported).toBe(true);
    setSoundboardSupported(false);
    soundboardStore.flush();
    expect(soundboardStore.getState().supported).toBe(false);
  });

  it("replaces catalog wholesale and normalizes entries", () => {
    setSoundboardSounds([
      horn,
      { ...horn, name: "Duplicate" },
      { ...clap, emoji: "" },
      { id: "bad" } as never,
      null as never,
    ]);
    soundboardStore.flush();
    const s = soundboardStore.getState();
    expect(s.loaded).toBe(true);
    expect(s.sounds).toHaveLength(2);
    expect(s.sounds[0]!.name).toBe("Airhorn");
    expect(s.sounds[1]!.emoji).toBeNull();

    setSoundboardSounds([clap]);
    soundboardStore.flush();
    expect(soundboardStore.getState().sounds.map((c) => c.id)).toEqual([2]);
  });

  it("drops a stale fetch reply overtaken by a newer write", () => {
    const revAtFetch = soundboardStore.getState().rev;
    setSoundboardSounds([clap]);
    setSoundboardSounds([horn], revAtFetch);
    soundboardStore.flush();
    expect(soundboardStore.getState().sounds.map((c) => c.name)).toEqual(["Clap"]);
  });

  it("tracks and clears per-user active playing badges", () => {
    setSoundboardPlaying(7, { soundId: 1, name: "Airhorn", emoji: "📣" });
    setSoundboardPlaying(8, { soundId: 2, name: "Clap", emoji: null });
    soundboardStore.flush();
    expect(soundboardStore.getState().playingByUser.get(7)?.name).toBe("Airhorn");
    expect(soundboardStore.getState().playingByUser.get(8)?.emoji).toBeNull();

    setSoundboardPlaying(7, null);
    soundboardStore.flush();
    expect(soundboardStore.getState().playingByUser.has(7)).toBe(false);
    expect(soundboardStore.getState().playingByUser.has(8)).toBe(true);

    clearSoundboardPlaying();
    soundboardStore.flush();
    expect(soundboardStore.getState().playingByUser.size).toBe(0);
  });

  it("resets on session reset and bumps rev to reject stale fetches", () => {
    setSoundboardSupported(true);
    setSoundboardSounds([horn]);
    setSoundboardPlaying(7, { soundId: 1, name: "Airhorn", emoji: "📣" });
    soundboardStore.flush();
    const revBefore = soundboardStore.getState().rev;

    runSessionResets("server_switch");
    soundboardStore.flush();
    const s = soundboardStore.getState();
    expect(s.sounds).toEqual([]);
    expect(s.loaded).toBe(false);
    expect(s.supported).toBe(false);
    expect(s.playingByUser.size).toBe(0);

    setSoundboardSounds([horn], revBefore);
    soundboardStore.flush();
    expect(soundboardStore.getState().sounds).toEqual([]);
  });
});
