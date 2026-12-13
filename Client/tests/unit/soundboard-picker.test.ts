import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as voiceSession from "../helpers/voiceSessionMock";

vi.mock("../../src/features/voice/livekitSession", () => voiceSession.defaults());

import { useMountContainer } from "../helpers/mountContainer";
import { pressComposingEnter } from "../helpers/keyEvents";
import {
  createSoundboardPicker,
  soundboardMatches,
} from "../../src/features/voice/SoundboardPicker";
import { getRecentSoundboardIds } from "../../src/features/voice/soundboardRecent";
import { soundboardBlockReason } from "../../src/features/voice/soundboardControl";
import { createVoiceWidget } from "../../src/features/voice/VoiceWidget";
import {
  clearSoundboard,
  setSoundboardSounds,
  setSoundboardSupported,
  soundboardStore,
} from "../../src/stores/soundboard.store";
import { resetVoiceStore, voiceStore } from "../../src/stores/voice.store";
import { uiStore } from "../../src/stores/ui.store";
import { getSoundboardVolume, setSoundboardVolume } from "../../src/lib/voice/audioVolumePrefs";

const CLIPS = [
  {
    id: 1,
    name: "Airhorn",
    emoji: "📣",
    volume: 100,
    duration_ms: 1200,
    url: "/api/v1/soundboard/1/audio",
  },
  {
    id: 2,
    name: "Rimshot",
    emoji: "🥁",
    volume: 80,
    duration_ms: 900,
    url: "/api/v1/soundboard/2/audio",
  },
  {
    id: 3,
    name: "Sad Trombone",
    emoji: null,
    volume: 90,
    duration_ms: 2000,
    url: "/api/v1/soundboard/3/audio",
  },
];

describe("SoundboardPicker", () => {
  let container: HTMLDivElement;
  useMountContainer(
    (c) => {
      container = c;
    },
    () => localStorage.clear(),
  );

  beforeEach(() => {
    localStorage.clear();
    clearSoundboard();
    setSoundboardVolume(100);
    soundboardStore.flush();
    resetVoiceStore();
    voiceStore.flush();
  });

  function mountPicker(canManage = false) {
    const onPlay = vi.fn();
    const onStop = vi.fn();
    const onClose = vi.fn();
    const picker = createSoundboardPicker({ canManage, onPlay, onStop, onClose });
    container.appendChild(picker.element);
    return { picker, onPlay, onStop, onClose };
  }

  const items = (root: HTMLElement, grid = "soundboard-all"): HTMLElement[] =>
    Array.from(root.querySelectorAll<HTMLElement>(`[data-testid="${grid}"] .sbp-item`));

  it("renders clips with emoji or fallback speaker icon and allows rapid-fire clicks with zero cooldown", () => {
    setSoundboardSounds(CLIPS);
    soundboardStore.flush();

    const { picker, onPlay } = mountPicker();
    const list = items(picker.element);
    expect(list.map((i) => i.dataset["soundId"])).toEqual(["1", "2", "3"]);
    expect(list[0]!.querySelector(".sbp-emoji")?.textContent).toBe("📣");
    expect(list[2]!.querySelector("svg")?.getAttribute("data-icon")).toBe("volume-2");

    // 5 rapid clicks trigger onPlay 5 times immediately (no cooldown).
    for (let i = 0; i < 5; i += 1) list[0]!.click();
    expect(onPlay).toHaveBeenCalledTimes(5);
    expect(getRecentSoundboardIds()).toEqual([1]);

    // Recent appears on next open without disrupting active rapid clicks.
    picker.destroy();
    picker.element.remove();
    const second = mountPicker();
    expect(
      items(second.picker.element, "soundboard-recent").map((i) => i.dataset["soundId"]),
    ).toEqual(["1"]);
    second.picker.destroy();
  });

  it("filters by name and emoji, and shows empty/no-match/admin-hint states", () => {
    const emptyUser = mountPicker(false);
    expect(emptyUser.picker.element.textContent).toContain(
      "This server has no soundboard clips yet",
    );
    expect(
      emptyUser.picker.element.querySelector('[data-testid="soundboard-empty-admin-hint"]'),
    ).toBeNull();
    emptyUser.picker.destroy();
    emptyUser.picker.element.remove();

    const emptyAdmin = mountPicker(true);
    expect(
      emptyAdmin.picker.element.querySelector('[data-testid="soundboard-empty-admin-hint"]')
        ?.textContent,
    ).toContain("Manage Server");
    emptyAdmin.picker.destroy();
    emptyAdmin.picker.element.remove();

    setSoundboardSounds(CLIPS);
    soundboardStore.flush();
    const { picker } = mountPicker();
    const search = picker.element.querySelector<HTMLInputElement>(
      '[data-testid="soundboard-search"]',
    )!;
    search.value = "🥁";
    search.dispatchEvent(new Event("input"));
    expect(items(picker.element).map((i) => i.dataset["soundId"])).toEqual(["2"]);

    search.value = "zzz";
    search.dispatchEvent(new Event("input"));
    expect(
      picker.element.querySelector('[data-testid="soundboard-no-match"]')?.textContent,
    ).toContain("No sounds match your search");
    expect(soundboardMatches(CLIPS[0]!, " air ")).toBe(true);
    picker.destroy();
  });

  it("controls master soundboard volume, Stop button, live updates, Enter and Escape", () => {
    setSoundboardSounds(CLIPS);
    soundboardStore.flush();
    const { picker, onPlay, onStop, onClose } = mountPicker();

    const slider = picker.element.querySelector<HTMLInputElement>(
      '[data-testid="soundboard-volume-slider"]',
    )!;
    slider.value = "40";
    slider.dispatchEvent(new Event("input"));
    expect(getSoundboardVolume()).toBe(40);
    expect(picker.element.querySelector('[data-testid="soundboard-volume-val"]')?.textContent).toBe(
      "40%",
    );

    picker.element.querySelector<HTMLButtonElement>('[data-testid="soundboard-stop-btn"]')!.click();
    expect(onStop).toHaveBeenCalledTimes(1);

    setSoundboardSounds([CLIPS[1]!]);
    soundboardStore.flush();
    expect(items(picker.element).map((i) => i.dataset["soundId"])).toEqual(["2"]);

    const search = picker.element.querySelector<HTMLInputElement>(
      '[data-testid="soundboard-search"]',
    )!;
    pressComposingEnter(search);
    expect(onPlay).not.toHaveBeenCalled();

    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(onPlay).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }));

    picker.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
    picker.destroy();
  });
});

describe("soundboardControl & VoiceWidget button gating", () => {
  let container: HTMLDivElement;
  useMountContainer((c) => {
    container = c;
  });

  afterEach(() => {
    clearSoundboard();
    resetVoiceStore();
    soundboardStore.flush();
    voiceStore.flush();
  });

  it("returns expected disabled reasons and allows self-muted users", () => {
    expect(
      soundboardBlockReason({
        connected: false,
        afkLocked: false,
        deafened: false,
        serverMuted: false,
        speakDenied: false,
      }),
    ).toBe("Connect to a voice channel to use the soundboard");
    expect(
      soundboardBlockReason({
        connected: true,
        afkLocked: true,
        deafened: false,
        serverMuted: false,
        speakDenied: false,
      }),
    ).toBe("You can't play soundboard clips in the AFK channel");
    expect(
      soundboardBlockReason({
        connected: true,
        afkLocked: false,
        deafened: true,
        serverMuted: false,
        speakDenied: false,
      }),
    ).toBe("You can't play soundboard clips while deafened");
    expect(
      soundboardBlockReason({
        connected: true,
        afkLocked: false,
        deafened: false,
        serverMuted: true,
        speakDenied: false,
      }),
    ).toBe("You can't play soundboard clips while server muted");
    expect(
      soundboardBlockReason({
        connected: true,
        afkLocked: false,
        deafened: false,
        serverMuted: false,
        speakDenied: true,
      }),
    ).toBe("You don't have permission to speak in this channel");
    expect(
      soundboardBlockReason({
        connected: true,
        afkLocked: false,
        deafened: false,
        serverMuted: false,
        speakDenied: false,
      }),
    ).toBeNull();
  });

  it("mounts hidden when unsupported, enabled when self-muted, and disabled per reason in VoiceWidget", async () => {
    uiStore.setState((prev) => ({ ...prev, connectionStatus: "connected" }));
    voiceStore.setState((prev) => ({
      ...prev,
      currentChannelId: 10,
      voiceStatus: "connected",
      localMuted: true,
      localDeafened: false,
      localServerMuted: false,
      localServerDeafened: false,
      inAfkChannel: false,
      speakDenied: false,
    }));
    voiceStore.flush();

    const widget = createVoiceWidget({
      onCameraToggle: vi.fn(),
      onScreenshareToggle: vi.fn(),
      onDisconnect: vi.fn(),
    });
    widget.mount(container);

    const btn = () =>
      container.querySelector<HTMLButtonElement>('[data-testid="vw-soundboard-btn"]')!;
    expect(btn().hidden).toBe(true);

    setSoundboardSupported(true);
    soundboardStore.flush();
    expect(btn().hidden).toBe(false);
    // Allowed even while localMuted === true!
    expect(btn().disabled).toBe(false);

    // Clicking opens lazy picker popover.
    setSoundboardSounds(CLIPS);
    soundboardStore.flush();
    btn().click();
    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="soundboard-picker"]')).not.toBeNull();
    });

    // Server mute disables and closes popover.
    voiceStore.setState((prev) => ({ ...prev, localServerMuted: true }));
    voiceStore.flush();
    expect(btn().disabled).toBe(true);
    expect(btn().title).toBe("You can't play soundboard clips while server muted");
    expect(
      container.querySelector('[data-testid="vw-soundboard-panel"]')?.classList.contains("visible"),
    ).toBe(false);

    // Local deafen disables, closes an open popover, and undeafen re-enables.
    voiceStore.setState((prev) => ({ ...prev, localServerMuted: false }));
    voiceStore.flush();
    expect(btn().disabled).toBe(false);
    btn().click();
    expect(
      container.querySelector('[data-testid="vw-soundboard-panel"]')?.classList.contains("visible"),
    ).toBe(true);
    voiceStore.setState((prev) => ({ ...prev, localDeafened: true }));
    voiceStore.flush();
    expect(btn().disabled).toBe(true);
    expect(btn().title).toBe("You can't play soundboard clips while deafened");
    expect(
      container.querySelector('[data-testid="vw-soundboard-panel"]')?.classList.contains("visible"),
    ).toBe(false);
    voiceStore.setState((prev) => ({ ...prev, localDeafened: false }));
    voiceStore.flush();
    expect(btn().disabled).toBe(false);

    // SpeakVoice denied disables with reason.
    voiceStore.setState((prev) => ({ ...prev, localServerMuted: false, speakDenied: true }));
    voiceStore.flush();
    expect(btn().disabled).toBe(true);
    expect(btn().title).toBe("You don't have permission to speak in this channel");

    widget.destroy?.();
  });
});
