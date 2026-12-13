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
import {
  closeGridSoundboardPopover,
  soundboardBlockReason,
  toggleGridSoundboardPopover,
} from "../../src/features/voice/soundboardControl";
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
    closeGridSoundboardPopover();
    document.documentElement.classList.remove("layout-deck");
    vi.unstubAllGlobals();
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

    // Clicking opens lazy floating picker popover on document.body (outside .voice-widget).
    setSoundboardSounds(CLIPS);
    soundboardStore.flush();
    btn().click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="soundboard-picker"]')).not.toBeNull();
    });
    expect(container.querySelector('[data-testid="vw-soundboard-panel"]')).toBeNull();
    expect(document.querySelector('[data-testid="vw-soundboard-panel"]')?.parentElement).toBe(
      document.body,
    );

    // Server mute disables and removes floating popover.
    voiceStore.setState((prev) => ({ ...prev, localServerMuted: true }));
    voiceStore.flush();
    expect(btn().disabled).toBe(true);
    expect(btn().title).toBe("You can't play soundboard clips while server muted");
    expect(document.querySelector('[data-testid="vw-soundboard-panel"]')).toBeNull();

    // Local deafen disables, closes an open popover, and undeafen re-enables.
    voiceStore.setState((prev) => ({ ...prev, localServerMuted: false }));
    voiceStore.flush();
    expect(btn().disabled).toBe(false);
    btn().click();
    expect(
      document.querySelector('[data-testid="vw-soundboard-panel"]')?.classList.contains("visible"),
    ).toBe(true);
    voiceStore.setState((prev) => ({ ...prev, localDeafened: true }));
    voiceStore.flush();
    expect(btn().disabled).toBe(true);
    expect(btn().title).toBe("You can't play soundboard clips while deafened");
    expect(document.querySelector('[data-testid="vw-soundboard-panel"]')).toBeNull();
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

  it("mounts floating viewport-clamped popover in Classic layout and dismisses on outside click / Escape", async () => {
    document.documentElement.classList.remove("layout-deck");
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 800);
    uiStore.setState((prev) => ({ ...prev, connectionStatus: "connected" }));
    voiceStore.setState((prev) => ({
      ...prev,
      currentChannelId: 10,
      voiceStatus: "connected",
      localMuted: false,
      localDeafened: false,
      localServerMuted: false,
      localServerDeafened: false,
      inAfkChannel: false,
      speakDenied: false,
    }));
    voiceStore.flush();
    setSoundboardSupported(true);
    setSoundboardSounds(CLIPS);
    soundboardStore.flush();

    const widget = createVoiceWidget({
      onCameraToggle: vi.fn(),
      onScreenshareToggle: vi.fn(),
      onDisconnect: vi.fn(),
    });
    widget.mount(container);

    const btn = container.querySelector<HTMLButtonElement>('[data-testid="vw-soundboard-btn"]')!;
    btn.getBoundingClientRect = () =>
      ({ left: 16, width: 32, top: 720, right: 48, bottom: 752, height: 32 }) as DOMRect;

    btn.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="soundboard-picker"]')).not.toBeNull();
    });
    const panel = document.querySelector<HTMLElement>('[data-testid="vw-soundboard-panel"]')!;
    expect(panel.parentElement).toBe(document.body);
    expect(panel.classList.contains("vw-pop")).toBe(true);
    expect(container.querySelector(".voice-widget")?.contains(panel)).toBe(false);
    expect(Number.parseFloat(panel.style.left)).toBeGreaterThanOrEqual(8);
    expect(panel.style.left).toBe("8px");

    // Outside click dismisses.
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(document.querySelector('[data-testid="vw-soundboard-panel"]')).toBeNull();

    // Reopen and dismiss with Escape.
    btn.focus();
    btn.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="vw-soundboard-panel"]')).not.toBeNull();
    });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector('[data-testid="vw-soundboard-panel"]')).toBeNull();

    widget.destroy?.();
  });

  it("clamps VoiceWidget soundboard popover inside right viewport edge under Command Deck", async () => {
    document.documentElement.classList.add("layout-deck");
    vi.stubGlobal("innerWidth", 1920);
    vi.stubGlobal("innerHeight", 1080);

    uiStore.setState((prev) => ({ ...prev, connectionStatus: "connected" }));
    voiceStore.setState((prev) => ({
      ...prev,
      currentChannelId: 10,
      voiceStatus: "connected",
      localMuted: false,
      localDeafened: false,
      localServerMuted: false,
      localServerDeafened: false,
      inAfkChannel: false,
      speakDenied: false,
    }));
    voiceStore.flush();
    setSoundboardSupported(true);
    setSoundboardSounds(CLIPS);
    soundboardStore.flush();

    const statusBar = document.createElement("div");
    statusBar.className = "deck-status-bar";
    statusBar.getBoundingClientRect = () =>
      ({ left: 0, width: 1920, top: 1034, right: 1920, bottom: 1080, height: 46 }) as DOMRect;
    container.appendChild(statusBar);

    const widget = createVoiceWidget({
      onCameraToggle: vi.fn(),
      onScreenshareToggle: vi.fn(),
      onDisconnect: vi.fn(),
    });
    widget.mount(statusBar);

    const btn = statusBar.querySelector<HTMLButtonElement>('[data-testid="vw-soundboard-btn"]')!;
    btn.getBoundingClientRect = () =>
      ({ left: 1844, width: 32, top: 1041, right: 1876, bottom: 1073, height: 32 }) as DOMRect;

    btn.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="soundboard-picker"]')).not.toBeNull();
    });
    const panel = document.querySelector<HTMLElement>('[data-testid="vw-soundboard-panel"]')!;
    expect(panel.style.left).toBe("1592px");
    expect(panel.style.bottom).toBe("56px");

    widget.destroy?.();
  });

  it("keeps only one Soundboard popover open between VoiceWidget and VideoGrid call bar", async () => {
    uiStore.setState((prev) => ({ ...prev, connectionStatus: "connected" }));
    voiceStore.setState((prev) => ({
      ...prev,
      currentChannelId: 10,
      voiceStatus: "connected",
      localMuted: false,
      localDeafened: false,
      localServerMuted: false,
      localServerDeafened: false,
      inAfkChannel: false,
      speakDenied: false,
    }));
    voiceStore.flush();
    setSoundboardSupported(true);
    setSoundboardSounds(CLIPS);
    soundboardStore.flush();

    const widget = createVoiceWidget({
      onCameraToggle: vi.fn(),
      onScreenshareToggle: vi.fn(),
      onDisconnect: vi.fn(),
    });
    widget.mount(container);

    const vwBtn = container.querySelector<HTMLButtonElement>('[data-testid="vw-soundboard-btn"]')!;
    vwBtn.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="vw-soundboard-panel"]')).not.toBeNull();
    });

    const gridBtn = document.createElement("button");
    gridBtn.type = "button";
    gridBtn.dataset["callControl"] = "soundboard";
    container.appendChild(gridBtn);
    const gridCtrl = new AbortController();

    toggleGridSoundboardPopover({
      anchor: gridBtn,
      container,
      signal: gridCtrl.signal,
    });
    expect(document.querySelector('[data-testid="vw-soundboard-panel"]')).toBeNull();
    expect(container.querySelector('[data-testid="grid-soundboard-popover"]')).not.toBeNull();

    vwBtn.click();
    expect(container.querySelector('[data-testid="grid-soundboard-popover"]')).toBeNull();
    expect(document.querySelector('[data-testid="vw-soundboard-panel"]')).not.toBeNull();

    gridCtrl.abort();
    widget.destroy?.();
  });
});
