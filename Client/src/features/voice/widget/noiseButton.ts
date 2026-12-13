import { createElement } from "@lib/dom";
import { createIcon } from "@lib/icons";
import { loadPref, savePref } from "@lib/prefs/preferences";
import { reapplyEnhancedNoiseSuppression } from "../livekitSession";
import { voiceText as t } from "../../../i18n/voice";

/** Build the Enhanced Noise Suppression header toggle button. */
export function createNoiseButton(signal: AbortSignal): HTMLButtonElement {
  const nsLabel = t("widget.control.noiseSuppression");
  const btn = createElement("button", {
    type: "button",
    class: "vw-ns",
    "aria-label": nsLabel,
    title: nsLabel,
    "data-testid": "vw-ns",
  });
  btn.appendChild(createIcon("audio-lines", 14));
  btn.addEventListener(
    "click",
    () => {
      savePref("enhancedNoiseSuppression", !loadPref("enhancedNoiseSuppression", false));
      void reapplyEnhancedNoiseSuppression();
    },
    { signal },
  );
  return btn;
}
