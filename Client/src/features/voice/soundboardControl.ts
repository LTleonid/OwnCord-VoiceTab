/**
 * Shared Soundboard button state and lazy popover host for both the VoiceWidget
 * control row (via createDeckPopover) and the VideoGrid call bar.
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
import { createDeckPopover, type DeckPopover } from "./widget/deckPopover";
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

function mountLazyPicker(panel: HTMLElement, scope: Disposable, onClose: () => void): void {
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

export interface VoiceWidgetSoundboard {
  readonly button: HTMLButtonElement;
  readonly panel: HTMLDivElement;
  sync(voice: VoiceState, connectionStatus: UiState["connectionStatus"]): void;
  close(): void;
}

/** Create the VoiceWidget Soundboard button and Deck-anchored popover host. */
export function createVoiceWidgetSoundboard(options: {
  readonly signal: AbortSignal;
  readonly base: () => Element | null;
}): VoiceWidgetSoundboard {
  const button = createElement("button", {
    type: "button",
    class: "vw-soundboard-btn",
    "aria-label": soundboardText("button.label"),
    "data-testid": "vw-soundboard-btn",
  });
  button.appendChild(createIcon("audio-lines", 18));

  const panel = createElement("div", {
    class: "vw-soundboard-panel",
    "data-testid": "vw-soundboard-panel",
  });

  let openScope: Disposable | null = null;
  const closeOpenScope = (): void => {
    openScope?.destroy();
    openScope = null;
    clearChildren(panel);
  };

  const popover: DeckPopover = createDeckPopover({
    panel,
    anchor: button,
    openClass: "visible",
    inlineToggle: true,
    signal: options.signal,
    base: options.base,
    onChange: (open) => {
      closeOpenScope();
      if (!open) return;
      openScope = new Disposable();
      mountLazyPicker(panel, openScope, () => popover.close(true));
    },
  });

  button.addEventListener(
    "click",
    (e) => {
      if (button.disabled || button.hidden) return;
      popover.toggle(e.detail === 0);
    },
    { signal: options.signal },
  );

  options.signal.addEventListener("abort", closeOpenScope, { once: true });

  return {
    button,
    panel,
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
      if (!enabled) popover.close();
      else popover.sync();
    },
    close() {
      popover.close();
    },
  };
}

let activeGridHost: {
  readonly anchor: HTMLButtonElement;
  readonly close: (restoreFocus?: boolean) => void;
} | null = null;

/** Close any open VideoGrid Soundboard popover. */
export function closeGridSoundboardPopover(restoreFocus = false): void {
  activeGridHost?.close(restoreFocus);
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
  if (!enabled && activeGridHost?.anchor === btn) {
    closeGridSoundboardPopover();
  }
}

/** Toggle the floating Soundboard popover anchored to a VideoGrid call bar button. */
export function toggleGridSoundboardPopover(options: {
  readonly anchor: HTMLButtonElement;
  readonly container: HTMLElement;
  readonly signal: AbortSignal;
}): void {
  const { anchor, container, signal } = options;
  if (anchor.disabled || anchor.hidden || signal.aborted) return;

  if (activeGridHost?.anchor === anchor) {
    closeGridSoundboardPopover();
    return;
  }
  closeGridSoundboardPopover();

  const doc = anchor.ownerDocument;
  const win = doc.defaultView ?? window;
  const scope = new Disposable();
  const panel = createElement("div", {
    class: "vw-soundboard-panel vw-pop visible sbp-grid-pop",
    "data-testid": "grid-soundboard-popover",
  });
  anchor.setAttribute("aria-haspopup", "dialog");
  anchor.setAttribute("aria-expanded", "true");
  container.appendChild(panel);

  const place = (): void => {
    const rect = anchor.getBoundingClientRect();
    const spot = placePopover(
      rect,
      panel.offsetWidth || 320,
      { width: win.innerWidth, height: win.innerHeight },
      rect.top,
    );
    panel.style.left = `${spot.left}px`;
    panel.style.bottom = `${spot.bottom}px`;
    panel.style.setProperty("--deck-pop-arrow", `${spot.arrow}px`);
    panel.style.maxHeight = `${spot.maxHeight}px`;
  };

  let closed = false;
  const close = (restoreFocus = false): void => {
    if (closed) return;
    closed = true;
    if (activeGridHost?.anchor === anchor) activeGridHost = null;
    scope.destroy();
    panel.remove();
    anchor.setAttribute("aria-expanded", "false");
    if (restoreFocus && anchor.isConnected) anchor.focus();
  };

  activeGridHost = { anchor, close };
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
  mountLazyPicker(panel, scope, () => close(true));
}
