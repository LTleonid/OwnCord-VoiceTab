/**
 * SoundboardPicker — lazy-loaded soundboard popover content: search box,
 * master Soundboard volume slider (0..100%), Stop sounds button, Recent section,
 * and clip grid. Zero click cooldown so rapid-fire/overlapping plays work.
 */

import { Disposable } from "@lib/disposable";
import { clearChildren, createElement, setText } from "@lib/dom";
import { createIcon } from "@lib/icons";
import { isImeCommit } from "@lib/text/ime";
import { enableRovingNavigation, setRovingTabindex } from "@lib/ui/a11y";
import {
  getSoundboardVolume,
  onSoundboardVolumeChange,
  setSoundboardVolume,
} from "@lib/voice/audioVolumePrefs";
import { soundboardStore, type SoundboardSound } from "@stores/soundboard.store";
import { soundboardText } from "../../i18n/soundboard";
import { wirePickerKeys } from "../messaging/pickerKeys";
import { addRecentSoundboard, getRecentSoundboardIds } from "./soundboardRecent";

export interface SoundboardPickerOptions {
  /** Whether the viewer holds MANAGE_SERVER, so the empty state mentions the admin panel. */
  readonly canManage: boolean;
  readonly onPlay: (sound: SoundboardSound) => void;
  readonly onStop: () => void;
  readonly onClose: () => void;
}

const GRID_COLUMNS = 3;

/** Whether a soundboard clip matches the query by name or related emoji. */
export function soundboardMatches(sound: SoundboardSound, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return sound.name.toLowerCase().includes(q) || (sound.emoji?.includes(q) ?? false);
}

function buildClipTile(sound: SoundboardSound): HTMLButtonElement {
  const item = createElement("button", {
    type: "button",
    class: "sp-item sbp-item",
    role: "option",
    tabindex: "-1",
    title: sound.name,
    "aria-label": soundboardText("picker.playLabel", { name: sound.name }),
    "data-sound-id": String(sound.id),
    "data-testid": `soundboard-item-${sound.id}`,
  });

  const glyph = createElement("span", { class: "sbp-emoji", "aria-hidden": "true" });
  if (sound.emoji !== null) {
    setText(glyph, sound.emoji);
  } else {
    glyph.appendChild(createIcon("volume-2", 18));
  }

  const label = createElement("span", { class: "sbp-name" }, sound.name);
  item.append(glyph, label);
  return item;
}

/** Build and wire the soundboard picker DOM node. */
export function createSoundboardPicker(options: SoundboardPickerOptions): {
  readonly element: HTMLDivElement;
  destroy(): void;
} {
  const disposable = new Disposable();
  const signal = disposable.signal;

  const root = createElement("div", {
    class: "expression-popup sticker-picker soundboard-picker open",
    role: "dialog",
    "aria-label": soundboardText("picker.label"),
    "data-testid": "soundboard-picker",
  });

  const header = createElement("div", { class: "sp-header sbp-header" });
  const searchInput = createElement("input", {
    class: "sp-search",
    type: "text",
    placeholder: soundboardText("picker.search"),
    "aria-label": soundboardText("picker.searchLabel"),
    "data-testid": "soundboard-search",
    autocomplete: "off",
  });

  const controls = createElement("div", { class: "sbp-controls" });
  const volIcon = createElement("span", { class: "sbp-volume-icon", "aria-hidden": "true" });
  volIcon.appendChild(createIcon("volume-2", 14));

  const initialVol = Math.round(getSoundboardVolume());
  const volSlider = createElement("input", {
    type: "range",
    class: "settings-slider sbp-volume-slider",
    min: "0",
    max: "100",
    value: String(initialVol),
    "aria-label": soundboardText("picker.volume"),
    "data-testid": "soundboard-volume-slider",
  });
  const volVal = createElement(
    "span",
    { class: "sbp-volume-val", "data-testid": "soundboard-volume-val" },
    soundboardText("picker.volumePercent", { percent: initialVol }),
  );

  const stopBtn = createElement("button", {
    type: "button",
    class: "sbp-stop-btn",
    "aria-label": soundboardText("picker.stop"),
    title: soundboardText("picker.stop"),
    "data-testid": "soundboard-stop-btn",
  });
  stopBtn.append(
    createIcon("volume-x", 14),
    createElement("span", {}, soundboardText("picker.stop")),
  );

  controls.append(volIcon, volSlider, volVal, stopBtn);
  header.append(searchInput, controls);

  const body = createElement("div", { class: "sp-body sbp-body" });
  root.append(header, body);

  function appendSection(
    label: string | null,
    list: readonly SoundboardSound[],
    testId: string,
  ): void {
    if (label !== null) {
      body.appendChild(createElement("div", { class: "sp-label" }, label));
    }
    const grid = createElement("div", {
      class: "sp-grid sbp-grid",
      role: "listbox",
      "aria-label": label ?? soundboardText("picker.listLabel"),
      "data-testid": testId,
    });
    for (const s of list) grid.appendChild(buildClipTile(s));
    body.appendChild(grid);
  }

  function render(): void {
    clearChildren(body);
    const all = soundboardStore.getState().sounds;
    if (all.length === 0) {
      const empty = createElement(
        "div",
        { class: "sp-empty", "data-testid": "soundboard-empty" },
        soundboardText("picker.empty"),
      );
      if (options.canManage) {
        empty.appendChild(
          createElement(
            "div",
            { class: "sp-empty-hint", "data-testid": "soundboard-empty-admin-hint" },
            soundboardText("picker.emptyAdminHint"),
          ),
        );
      }
      body.appendChild(empty);
      return;
    }

    const query = searchInput.value;
    const matching = all.filter((s) => soundboardMatches(s, query));
    if (matching.length === 0) {
      body.appendChild(
        createElement(
          "div",
          { class: "sbp-empty", "data-testid": "soundboard-no-match" },
          soundboardText("picker.none"),
        ),
      );
      return;
    }

    if (query.trim() === "") {
      const byId = new Map(all.map((s) => [s.id, s]));
      const recent = getRecentSoundboardIds()
        .map((id) => byId.get(id))
        .filter((s): s is SoundboardSound => s !== undefined);
      if (recent.length > 0) {
        appendSection(soundboardText("picker.recent"), recent, "soundboard-recent");
      }
      appendSection(soundboardText("picker.all"), matching, "soundboard-all");
    } else {
      appendSection(null, matching, "soundboard-all");
    }
    setRovingTabindex(body, ".sbp-item");
  }

  function triggerPlay(id: number): void {
    const sound = soundboardStore.getState().sounds.find((s) => s.id === id);
    if (sound === undefined) return;
    addRecentSoundboard(sound.id);
    options.onPlay(sound);
  }

  volSlider.addEventListener(
    "input",
    () => {
      const val = Number(volSlider.value);
      setSoundboardVolume(val);
      setText(volVal, soundboardText("picker.volumePercent", { percent: Math.round(val) }));
    },
    { signal },
  );

  disposable.addCleanup(
    onSoundboardVolumeChange((percent) => {
      const rounded = Math.round(percent);
      volSlider.value = String(rounded);
      setText(volVal, soundboardText("picker.volumePercent", { percent: rounded }));
    }, signal),
  );

  stopBtn.addEventListener("click", () => options.onStop(), { signal });

  body.addEventListener(
    "click",
    (e) => {
      const item = (e.target as Element | null)?.closest<HTMLElement>(".sbp-item");
      if (item === null || item === undefined) return;
      const id = Number(item.dataset["soundId"]);
      if (Number.isInteger(id)) triggerPlay(id);
    },
    { signal },
  );

  enableRovingNavigation(body, ".sbp-item", signal, "grid", GRID_COLUMNS);

  searchInput.addEventListener("input", render, { signal });
  searchInput.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Enter" || isImeCommit(e)) return;
      const first = body.querySelector<HTMLElement>(".sbp-item");
      if (first === null) return;
      e.preventDefault();
      const id = Number(first.dataset["soundId"]);
      if (Number.isInteger(id)) triggerPlay(id);
    },
    { signal },
  );

  wirePickerKeys(root, searchInput, options.onClose, signal);
  disposable.onStoreChange(soundboardStore, (s) => s.sounds, render);

  render();

  return {
    element: root,
    destroy: () => disposable.destroy(),
  };
}
