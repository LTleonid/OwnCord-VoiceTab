import { defineCatalog } from "./format";

/**
 * Voice soundboard: the voice widget and call deck button, disabled tooltips,
 * clip picker popover, playing badge labels, and playback errors.
 */
export const soundboardText = /* @__PURE__ */ defineCatalog("soundboard", {
  "button.label": "Soundboard",
  "button.notConnected": "Connect to a voice channel to use the soundboard",
  "button.afkLocked": "You can't play soundboard clips in the AFK channel",
  "button.serverMuted": "You can't play soundboard clips while server muted",
  "button.deafened": "You can't play soundboard clips while deafened",
  "button.speakDenied": "You don't have permission to speak in this channel",
  "picker.label": "Soundboard",
  "picker.search": "Search sounds",
  "picker.searchLabel": "Search sounds",
  "picker.listLabel": "Soundboard",
  "picker.volume": "Soundboard volume",
  "picker.volumePercent": "{percent}%",
  "picker.stop": "Stop sounds",
  "picker.recent": "Recent",
  "picker.all": "All sounds",
  "picker.none": "No sounds match your search",
  "picker.empty": "This server has no soundboard clips yet",
  "picker.emptyAdminHint":
    "Add clips in the server admin panel under Soundboard (you have the Manage Server permission).",
  "picker.playLabel": "Play {name}",
  "playing.label": "Playing {name}",
  "error.notFound": "That soundboard clip no longer exists",
});
