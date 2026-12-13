// soundboardRecent — persisted recently played soundboard clip IDs, scoped per
// user and server host because soundboard IDs are per-server integers.

import { loadStoredJson, saveStoredJson } from "@lib/prefs/preferences";
import { authStore } from "@stores/auth.store";
import { resolveServerUrl } from "../messaging/content/attachmentUrls";

const MAX_RECENT = 8;
// i18n-exempt: localStorage key prefix, not UI copy
const RECENT_PREFIX = "owncord:recent-soundboard";

function recentKey(): string {
  const userId = authStore.getState().user?.id ?? 0;
  return `${RECENT_PREFIX}:${userId}:${resolveServerUrl("/")}`;
}

function readRecent(): number[] {
  return loadStoredJson(
    recentKey(),
    (v) =>
      Array.isArray(v)
        ? v.filter((e): e is number => typeof e === "number" && Number.isInteger(e))
        : [],
    [],
  );
}

/** Recently played clip IDs, newest first. */
export function getRecentSoundboardIds(): number[] {
  return readRecent().slice(0, MAX_RECENT);
}

/** Prepend a clip ID to the recent list and persist it best-effort. */
export function addRecentSoundboard(id: number): void {
  const recent = readRecent().filter((e) => e !== id);
  recent.unshift(id);
  saveStoredJson(recentKey(), recent.slice(0, MAX_RECENT));
}
