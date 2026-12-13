/**
 * Shared Soundboard button state and unified floating popover host for both
 * the VoiceWidget control row (Classic & Command Deck) and the VideoGrid call bar.
 */

import { Disposable } from "@lib/disposable";
import { clearChildren, createElement } from "@lib/dom";
import { createIcon } from "@lib/icons";
import { isImeCommit } from "@lib/text/ime";
import { Permission } from "@lib/types";
import { placePopover } from "@lib/ui/deckPlacement";
import { createLazyScreen } from "@lib/ui/lazyScreen";
import { currentUserHasPermission } from "@stores/permissions";
import { soundboardStore } from "@stores/soundboard.store";
import type { UiState } from "@stores/ui.store";
import type { VoiceState } from "@stores/voice.store";
import { soundboardText } from "../../i18n/soundboard";
import type { CallState } from "./videoGrid/VideoGrid";

const soundboardPickerScreen = createLazyScreen(
  "soundboard-picker",
  () => import("./SoundboardPicker"),
);
const livekitSessionScreen = createLazyScreen(
  "soundboard-session",
  () => import("./livekitSession"),
);
const soundboardPlayerScreen = createLazyScreen(
  "soundboard-player",
  () => import("./soundboardPlayer"),
);

export interface SoundboardAccessFlags {
  readonly connected: boolean;
  readonly afkLocked: boolean;
  readonly deafened: boolean;
  readonly serverMuted: boolean;
  readonly speakDenied: boolean;
}

/** Return the disabled reason tooltip when Soundboard playback is blocked, or null if allowed. */
export function soundboardBlockReason(flags: SoundboardAccessFlags): string | null {
  if (!flags.connected) return soundboardText("button.notConnected");
  if (flags.afkLocked) return soundboardText("button.afkLocked");
  if (flags.deafened) return soundboardText("button.deafened");
  if (flags.serverMuted) return soundboardText("button.serverMuted");
  if (flags.speakDenied) return soundboardText("button.speakDenied");
  return null;
}

function mountLazyPicker(
  panel: HTMLElement,
  scope: Disposable,
  onClose: () => void,
  onMounted?: () => void,
): void {
  clearChildren(panel);
  void soundboardPickerScreen
    .load(() => !scope.signal.aborted)
    .then((mod) => {
      if (mod === null || scope.signal.aborted) return;
      const picker = mod.createSoundboardPicker({
        canManage: currentUserHasPermission(Permission.MANAGE_SERVER),
        onPlay: (sound) => {
          void livekitSessionScreen.load().then((lk) => lk?.sendSoundboardPlay(sound.id));
        },
        onStop: () => {
          void soundboardPlayerScreen.load().then((p) => p?.stopAllSoundboardSounds());
        },
        onClose,
      });
      panel.appendChild(picker.element);
      scope.addCleanup(() => picker.destroy());
      onMounted?.();
    });
}

function applyButtonState(btn: HTMLButtonElement, flags: SoundboardAccessFlags): boolean {
  const supported = soundboardStore.getState().supported;
  btn.hidden = !supported;
  const reason = soundboardBlockReason(flags);
  btn.disabled = reason !== null;
  btn.title = reason ?? soundboardText("button.label");
  return !btn.hidden && !btn.disabled;
}

interface ActiveSoundboardPopover {
  readonly anchor: HTMLButtonElement;
  readonly close: (restoreFocus?: boolean) => void;
  readonly place: () => void;
}

let activeSoundboardPopover: ActiveSoundboardPopover | null = null;

interface FloatingSoundboardOptions {
  readonly anchor: HTMLButtonElement;
  readonly container: HTMLElement;
  readonly testId: string;
  readonly extraClass?: string;
  readonly signal: AbortSignal;
  readonly base?: () => Element | null;
  readonly viaKeyboard?: boolean;
}

function openFloatingSoundboardPopover(options: FloatingSoundboardOptions): void {
  const { anchor, container, testId, extraClass, signal, base, viaKeyboard } = options;
  if (anchor.disabled || anchor.hidden || signal.aborted) return;

  if (activeSoundboardPopover?.anchor === anchor) {
    activeSoundboardPopover.close();
    return;
  }
  activeSoundboardPopover?.close();

  const doc = anchor.ownerDocument;
  const win = doc.defaultView ?? window;
  const scope = new Disposable();
  const panel = createElement("div", {
    class:
      extraClass !== undefined
        ? `vw-soundboard-panel vw-pop visible ${extraClass}`
        : "vw-soundboard-panel vw-pop visible",
    role: "dialog",
    "data-testid": testId,
  });
  anchor.setAttribute("aria-haspopup", "dialog");
  anchor.setAttribute("aria-expanded", "true");
  container.appendChild(panel);

  let closed = false;
  const close = (restoreFocus = false): void => {
    if (closed) return;
    closed = true;
    if (activeSoundboardPopover?.anchor === anchor) activeSoundboardPopover = null;
    scope.destroy();
    panel.remove();
    anchor.setAttribute("aria-expanded", "false");
    if (restoreFocus && anchor.isConnected) anchor.focus();
  };

  const place = (): void => {
    if (closed) return;
    if (!anchor.isConnected || anchor.hidden || anchor.disabled) {
      close();
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const baseEl = base?.() ?? anchor;
    const top = baseEl.getBoundingClientRect().top || rect.top;
    const vw = win.innerWidth;
    const vh = win.innerHeight;
    const fallbackWidth = (vw > 0 ? Math.min(320, Math.max(0, vw - 16)) : 0) || 320;
    const panelWidth = panel.offsetWidth || fallbackWidth;
    const spot = placePopover(rect, panelWidth, { width: vw || 1024, height: vh || 768 }, top);
    panel.style.left = `${spot.left}px`;
    panel.style.bottom = `${spot.bottom}px`;
    panel.style.setProperty("--deck-pop-arrow", `${spot.arrow}px`);
    if (vh > 0 && spot.maxHeight > 0) {
      panel.style.maxHeight = `${Math.min(360, Math.max(120, spot.maxHeight))}px`;
    } else {
      panel.style.removeProperty("max-height");
    }
  };

  activeSoundboardPopover = { anchor, close, place };
  signal.addEventListener("abort", () => close(), { once: true, signal: scope.signal });

  doc.addEventListener(
    "pointerdown",
    (e) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (panel.contains(target) || anchor.contains(target)) return;
      close();
    },
    { signal: scope.signal, capture: true },
  );

  doc.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || e.defaultPrevented || isImeCommit(e)) return;
      e.preventDefault();
      const active = doc.activeElement;
      close(active !== null && (panel.contains(active) || active === anchor));
    },
    { signal: scope.signal },
  );

  win.addEventListener("resize", place, { signal: scope.signal });

  place();
  mountLazyPicker(
    panel,
    scope,
    () => close(true),
    () => {
      if (closed) return;
      place();
      scope.onStoreChange(soundboardStore, (s) => s.sounds, place);
      if (viaKeyboard === true) {
        const search = panel.querySelector<HTMLElement>('[data-testid="soundboard-search"]');
        const target = search ?? panel;
        if (target === panel && !panel.hasAttribute("tabindex")) panel.tabIndex = -1;
        target.focus();
      }
    },
  );
}

export interface VoiceWidgetSoundboard {
  readonly button: HTMLButtonElement;
  sync(voice: VoiceState, connectionStatus: UiState["connectionStatus"]): void;
  close(): void;
}

/** Create the VoiceWidget Soundboard button and floating viewport-clamped popover host. */
export function createVoiceWidgetSoundboard(options: {
  readonly signal: AbortSignal;
  readonly base: () => Element | null;
}): VoiceWidgetSoundboard {
  const button = createElement("button", {
    type: "button",
    class: "vw-soundboard-btn",
    "aria-label": soundboardText("button.label"),
    "aria-haspopup": "dialog",
    "aria-expanded": "false",
    "data-testid": "vw-soundboard-btn",
  });
  button.appendChild(createIcon("audio-lines", 18));

  button.addEventListener(
    "click",
    (e) => {
      if (button.disabled || button.hidden) return;
      openFloatingSoundboardPopover({
        anchor: button,
        container: button.ownerDocument.body,
        testId: "vw-soundboard-panel",
        signal: options.signal,
        base: options.base,
        viaKeyboard: e.detail === 0,
      });
    },
    { signal: options.signal },
  );

  return {
    button,
    sync(voice, connectionStatus) {
      const enabled = applyButtonState(button, {
        connected:
          connectionStatus === "connected" &&
          voice.currentChannelId !== null &&
          voice.voiceStatus === "connected",
        afkLocked: voice.inAfkChannel === true,
        deafened: voice.localDeafened || voice.localServerDeafened === true,
        serverMuted: voice.localServerMuted === true,
        speakDenied: voice.speakDenied === true,
      });
      if (!enabled && activeSoundboardPopover?.anchor === button) {
        activeSoundboardPopover.close();
      } else if (activeSoundboardPopover?.anchor === button) {
        activeSoundboardPopover.place();
      }
    },
    close() {
      if (activeSoundboardPopover?.anchor === button) {
        activeSoundboardPopover.close();
      }
    },
  };
}

/** Close any open VideoGrid Soundboard popover. */
export function closeGridSoundboardPopover(restoreFocus = false): void {
  if (activeSoundboardPopover?.anchor.dataset["callControl"] === "soundboard") {
    activeSoundboardPopover.close(restoreFocus);
  }
}

/** Sync the VideoGrid call bar's Soundboard button visibility, disabled state, and popover. */
export function syncGridSoundboardButton(btn: HTMLButtonElement, cs: CallState): void {
  const enabled = applyButtonState(btn, {
    connected: cs.offline === undefined && cs.connecting !== true,
    afkLocked: cs.afkLocked === true,
    deafened: cs.deafened || cs.serverDeafened === true,
    serverMuted: cs.serverMuted === true,
    speakDenied: cs.speakDenied === true,
  });
  if (!enabled && activeSoundboardPopover?.anchor === btn) {
    activeSoundboardPopover.close();
  }
}

/** Toggle the floating Soundboard popover anchored to a VideoGrid call bar button. */
export function toggleGridSoundboardPopover(options: {
  readonly anchor: HTMLButtonElement;
  readonly container: HTMLElement;
  readonly signal: AbortSignal;
}): void {
  openFloatingSoundboardPopover({
    anchor: options.anchor,
    container: options.container,
    testId: "grid-soundboard-popover",
    extraClass: "sbp-grid-pop",
    signal: options.signal,
  });
}
