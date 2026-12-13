/** The store subscriptions that redraw the voice widget. */
import { voiceStore } from "@stores/voice.store";
import { soundboardStore } from "@stores/soundboard.store";
import { channelsStore } from "@stores/channels.store";
import { dmStore } from "@stores/dm.store";
import { uiStore } from "@stores/ui.store";
import { cameraBlockReason, shareBlockReason } from "../shareGate";

function selectVoiceWidgetSlice(s: ReturnType<typeof voiceStore.getState>) {
  return {
    channelId: s.currentChannelId,
    localDeafened: s.localDeafened,
    serverMuted: s.localServerMuted,
    serverDeafened: s.localServerDeafened,
    camera: s.localCamera,
    screenshare: s.localScreenshare,
    music: s.localMusic === true,
    listeningTo: s.listeningTo ?? null,
    musicSharers: s.musicSharers,
    shareRev: s.localShareRev,
    listenOnly: s.listenOnly,
    voiceStatus: s.voiceStatus,
    encryptionDegraded: s.encryptionDegraded === true,
    phoneCallHold: s.phoneCallHold === true,
    shareBlock: shareBlockReason(s),
    cameraBlock: cameraBlockReason(s),
    speakDenied: s.speakDenied === true,
    inAfkChannel: s.inAfkChannel === true,
  };
}

type VoiceWidgetSlice = ReturnType<typeof selectVoiceWidgetSlice>;

function sameVoiceWidgetSlice(a: VoiceWidgetSlice, b: VoiceWidgetSlice): boolean {
  return (Object.keys(a) as Array<keyof VoiceWidgetSlice>).every((key) => a[key] === b[key]);
}

/** Redraw on every change the widget shows; returns the unsubscribers. */
export function subscribeVoiceWidget(render: () => void): Array<() => void> {
  const unsubs: Array<() => void> = [];
  unsubs.push(voiceStore.subscribeSelector(selectVoiceWidgetSlice, render, sameVoiceWidgetSlice));
  // Freeze controls reactively when the WS socket drops (§3 connection status).
  unsubs.push(uiStore.subscribeSelector((s) => s.connectionStatus, render));
  unsubs.push(channelsStore.subscribeSelector((s) => s.channels, render));
  // render() reads the DM call's header name from dmStore, but nothing above
  // fires when it changes — a DM rename/nickname update only touches dmStore,
  // so the header went stale for the whole call.
  unsubs.push(dmStore.subscribeSelector((s) => s.channels, render));
  unsubs.push(soundboardStore.subscribeSelector((s) => s.supported, render));
  return unsubs;
}
