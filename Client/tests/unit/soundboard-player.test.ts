import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { SoundboardPlayedPayload } from "../../src/lib/types";

const fetchMediaMock = vi.fn<(...args: unknown[]) => Promise<string | null>>();

vi.mock("../../src/features/messaging/content/attachmentMedia", () => ({
  fetchMediaAsObjectUrl: (...args: unknown[]) => fetchMediaMock(...args),
}));
vi.mock("../../src/features/messaging/content/attachmentUrls", () => ({
  resolveServerUrl: (url: string) => (url.startsWith("/") ? `https://chat.example${url}` : url),
}));

import { soundboardStore, clearSoundboard } from "../../src/stores/soundboard.store";
import {
  voiceStore,
  resetVoiceStore,
  setLocalDeafened,
  updateVoiceState,
} from "../../src/stores/voice.store";
import {
  getSavedUserVolume,
  userLocalMuteKey,
  setAudioVolumeHost,
  setSoundboardVolume,
  setUserSoundboardMute,
} from "../../src/lib/voice/audioVolumePrefs";
import { loadPref, savePref } from "../../src/lib/prefs/preferences";
import { runSessionResets } from "../../src/lib/net/sessionRegistry";
import {
  computeSoundboardVolume,
  handleSoundboardPlayed,
  stopAllSoundboardSounds,
  stopSoundboardForUser,
} from "../../src/features/voice/soundboardPlayer";

class FakeAudio extends EventTarget {
  src: string;
  volume = 1;
  paused = false;
  sinkId = "";
  playCalls = 0;
  setSinkIdMock = vi.fn((id: string) => {
    this.sinkId = id;
    return Promise.resolve();
  });

  constructor(src = "") {
    super();
    this.src = src;
    audioInstances.push(this);
  }

  setSinkId(id: string): Promise<void> {
    return this.setSinkIdMock(id);
  }

  play(): Promise<void> {
    this.playCalls += 1;
    this.paused = false;
    return Promise.resolve();
  }

  pause(): void {
    this.paused = true;
  }

  removeAttribute(attr: string): void {
    if (attr === "src") this.src = "";
  }
}

let audioInstances: FakeAudio[] = [];

function clip(overrides: Partial<SoundboardPlayedPayload> = {}): SoundboardPlayedPayload {
  return {
    channel_id: 10,
    user_id: 42,
    sound_id: 5,
    name: "Airhorn",
    emoji: "📣",
    volume: 80,
    duration_ms: 1500,
    url: "/api/v1/soundboard/5/audio",
    ...overrides,
  };
}

function connectVoice(channelId = 10, userIds: number[] = [42, 43]): void {
  voiceStore.setState((prev) => ({
    ...prev,
    voiceStatus: "connected",
    currentChannelId: channelId,
    localDeafened: false,
    localServerDeafened: false,
  }));
  for (const uid of userIds) {
    updateVoiceState({
      channel_id: channelId,
      user_id: uid,
      username: `user-${uid}`,
      muted: false,
      deafened: false,
      camera: false,
      screenshare: false,
    });
  }
  voiceStore.flush();
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("soundboardPlayer", () => {
  beforeEach(() => {
    localStorage.clear();
    audioInstances = [];
    vi.stubGlobal("Audio", FakeAudio);
    fetchMediaMock.mockReset().mockResolvedValue("blob:https://chat.example/sound-1");
    setAudioVolumeHost("chat.example");
    stopAllSoundboardSounds();
    resetVoiceStore();
    clearSoundboard();
    voiceStore.flush();
    soundboardStore.flush();
    connectVoice(10);
  });

  afterEach(() => {
    stopAllSoundboardSounds();
    vi.unstubAllGlobals();
  });

  it("computes clamped playback volume from clip, master soundboard, and output volume", () => {
    setSoundboardVolume(50);
    savePref("outputVolume", 100);
    expect(computeSoundboardVolume(80)).toBeCloseTo(0.4, 5);

    savePref("outputVolume", 200);
    setSoundboardVolume(100);
    expect(computeSoundboardVolume(100)).toBe(1);
  });

  it("fetches authenticated blob URL, configures sink and volume, plays, and clears badge on ended", async () => {
    setSoundboardVolume(50);
    savePref("outputVolume", 100);
    savePref("audioOutputDevice", "headset-out");

    await handleSoundboardPlayed(clip({ volume: 80 }));
    soundboardStore.flush();

    expect(fetchMediaMock).toHaveBeenCalledWith(
      "https://chat.example/api/v1/soundboard/5/audio",
      "audio",
      { userInitiated: true },
    );
    expect(audioInstances).toHaveLength(1);
    const audio = audioInstances[0]!;
    expect(audio.src).toBe("blob:https://chat.example/sound-1");
    expect(audio.volume).toBeCloseTo(0.4, 5);
    expect(audio.setSinkIdMock).toHaveBeenCalledWith("headset-out");
    expect(audio.playCalls).toBe(1);
    expect(soundboardStore.getState().playingByUser.get(42)).toEqual({
      soundId: 5,
      name: "Airhorn",
      emoji: "📣",
    });

    audio.dispatchEvent(new Event("ended"));
    soundboardStore.flush();
    expect(soundboardStore.getState().playingByUser.has(42)).toBe(false);
  });

  it("ignores clips when disconnected, in another channel, or deafened", async () => {
    await handleSoundboardPlayed(clip({ channel_id: 99 }));
    expect(fetchMediaMock).not.toHaveBeenCalled();

    voiceStore.setState((prev) => ({ ...prev, voiceStatus: "joining" }));
    await handleSoundboardPlayed(clip());
    expect(fetchMediaMock).not.toHaveBeenCalled();

    connectVoice(10);
    setLocalDeafened(true);
    await handleSoundboardPlayed(clip());
    expect(fetchMediaMock).not.toHaveBeenCalled();

    setLocalDeafened(false);
    voiceStore.setState((prev) => ({ ...prev, localServerDeafened: true }));
    await handleSoundboardPlayed(clip());
    expect(fetchMediaMock).not.toHaveBeenCalled();
  });

  it("blocks and interrupts per-user Mute Soundboard while leaving mic voice mute/volume untouched", async () => {
    savePref("userVolume_42:chat.example", 145);
    await handleSoundboardPlayed(clip({ user_id: 42 }));
    await handleSoundboardPlayed(clip({ user_id: 43, sound_id: 6, name: "Rimshot" }));
    soundboardStore.flush();
    expect(audioInstances).toHaveLength(2);
    const u42Audio = audioInstances[0]!;
    const u43Audio = audioInstances[1]!;

    setUserSoundboardMute(42, true);
    soundboardStore.flush();

    expect(u42Audio.paused).toBe(true);
    expect(u43Audio.paused).toBe(false);
    expect(soundboardStore.getState().playingByUser.has(42)).toBe(false);
    expect(soundboardStore.getState().playingByUser.has(43)).toBe(true);

    // Voice mute & voice volume remain untouched.
    expect(loadPref(userLocalMuteKey(42), false)).toBe(false);
    expect(getSavedUserVolume(42)).toBe(145);

    // Subsequent clips from muted user are ignored, while unmuted peer still plays.
    fetchMediaMock.mockClear();
    await handleSoundboardPlayed(clip({ user_id: 42 }));
    expect(fetchMediaMock).not.toHaveBeenCalled();

    await handleSoundboardPlayed(clip({ user_id: 43, sound_id: 7 }));
    expect(fetchMediaMock).toHaveBeenCalledTimes(1);
  });

  it("allows rapid-fire overlapping clips with zero cooldown and caps at 8 per user (stopping oldest)", async () => {
    for (let i = 1; i <= 10; i += 1) {
      await handleSoundboardPlayed(clip({ sound_id: i, name: `Clip ${i}` }));
    }
    expect(audioInstances).toHaveLength(10);
    // Two oldest clips stopped; newest 8 stay active.
    expect(audioInstances[0]!.paused).toBe(true);
    expect(audioInstances[1]!.paused).toBe(true);
    for (let i = 2; i < 10; i += 1) {
      expect(audioInstances[i]!.paused).toBe(false);
    }
    soundboardStore.flush();
    expect(soundboardStore.getState().playingByUser.get(42)?.soundId).toBe(10);
  });

  it("stops active audio immediately on deafen, peer leave, channel leave, volume change, and session reset", async () => {
    await handleSoundboardPlayed(clip({ user_id: 42, volume: 100 }));
    await handleSoundboardPlayed(clip({ user_id: 43, volume: 100 }));
    const a42 = audioInstances[0]!;
    const a43 = audioInstances[1]!;

    setSoundboardVolume(25);
    expect(a42.volume).toBeCloseTo(0.25, 5);

    // Peer 42 leaves voice channel -> stops only 42.
    voiceStore.setState((prev) => {
      const ch = new Map(prev.voiceUsers.get(10));
      ch.delete(42);
      return { ...prev, voiceUsers: new Map([[10, ch]]) };
    });
    voiceStore.flush();
    await flushMicrotasks();
    expect(a42.paused).toBe(true);
    expect(a43.paused).toBe(false);

    // Local deafen stops remaining clips.
    setLocalDeafened(true);
    voiceStore.flush();
    await flushMicrotasks();
    expect(a43.paused).toBe(true);

    // Channel leave stops clips.
    connectVoice(10);
    await handleSoundboardPlayed(clip({ user_id: 43 }));
    const a43b = audioInstances[2]!;
    voiceStore.setState((prev) => ({ ...prev, currentChannelId: null, voiceStatus: "idle" }));
    voiceStore.flush();
    await flushMicrotasks();
    expect(a43b.paused).toBe(true);

    // Session reset stops clips.
    connectVoice(10);
    await handleSoundboardPlayed(clip({ user_id: 43 }));
    const a43c = audioInstances[3]!;
    runSessionResets("server_switch");
    expect(a43c.paused).toBe(true);
  });

  it("stopSoundboardForUser only stops that user", async () => {
    await handleSoundboardPlayed(clip({ user_id: 42 }));
    await handleSoundboardPlayed(clip({ user_id: 43 }));
    stopSoundboardForUser(42);
    expect(audioInstances[0]!.paused).toBe(true);
    expect(audioInstances[1]!.paused).toBe(false);
  });
});
