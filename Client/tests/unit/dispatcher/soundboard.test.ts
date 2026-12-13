import { describe, it, expect, vi, beforeEach } from "vitest";
import * as dispatcherMocks from "../../helpers/dispatcherMocks";
import { expectConsole } from "../../helpers/console";
import {
  soundboardStore,
  setSoundboardSounds,
  setSoundboardSupported,
} from "../../../src/stores/soundboard.store";
import { WsErrorCode } from "../../../src/lib/protocolTypes";
import {
  useDispatcherHarness,
  readyEvent,
  authOkEvent,
  mock,
  replaceDispatcher,
} from "../../helpers/dispatcherHarness";

vi.mock("/src/features/notifications/notifications", () => dispatcherMocks.notificationsMock());
vi.mock("../../../src/features/voice/livekitSession", () => dispatcherMocks.livekitSessionMock());
vi.mock("../../../src/features/voice/screenShare", () => dispatcherMocks.screenShareMock());
vi.mock("@lib/ui/toast", () => dispatcherMocks.toastMock());
vi.mock("../../../src/features/connection/identity", () => dispatcherMocks.identityMock());
vi.mock("../../../src/features/connection/dispatchContext", async (importOriginal) =>
  dispatcherMocks.dispatchContextMock(await importOriginal<object>()),
);

const playerMock = vi.fn();
vi.mock("../../../src/features/voice/soundboardPlayer", () => ({
  handleSoundboardPlayed: (...args: unknown[]) => playerMock(...args),
}));

const CLIPS = [
  {
    id: 1,
    name: "Horn",
    emoji: "📣",
    volume: 100,
    duration_ms: 900,
    url: "/api/v1/soundboard/1/audio",
  },
];

describe("WS Dispatcher soundboard routes", () => {
  useDispatcherHarness();

  beforeEach(() => {
    playerMock.mockReset();
    dispatcherMocks.mockShowToast.mockReset();
  });

  it("loads GET /soundboard on ready when capabilities.soundboard is true", async () => {
    const listSoundboard = vi.fn().mockResolvedValue(CLIPS);
    replaceDispatcher({
      listBlocks: vi.fn().mockResolvedValue({ blocked_user_ids: [] }),
      listSoundboard,
    });

    mock.dispatch("ready", readyEvent({ capabilities: { soundboard: true } }));
    soundboardStore.flush();
    expect(soundboardStore.getState().supported).toBe(true);
    expect(listSoundboard).toHaveBeenCalledTimes(1);

    await Promise.resolve();
    await Promise.resolve();
    soundboardStore.flush();
    expect(soundboardStore.getState().sounds).toEqual(CLIPS);
  });

  it("skips GET /soundboard and clears store when capabilities.soundboard is absent", () => {
    setSoundboardSupported(true);
    setSoundboardSounds(CLIPS);
    soundboardStore.flush();

    const listSoundboard = vi.fn().mockResolvedValue(CLIPS);
    replaceDispatcher({
      listBlocks: vi.fn().mockResolvedValue({ blocked_user_ids: [] }),
      listSoundboard,
    });

    mock.dispatch("ready", readyEvent());
    soundboardStore.flush();
    expect(soundboardStore.getState().supported).toBe(false);
    expect(soundboardStore.getState().sounds).toEqual([]);
    expect(listSoundboard).not.toHaveBeenCalled();
  });

  it("refreshes soundboard clips on auth_ok resume when supported", async () => {
    setSoundboardSupported(true);
    soundboardStore.flush();
    const listSoundboard = vi.fn().mockResolvedValue(CLIPS);
    replaceDispatcher({
      listBlocks: vi.fn().mockResolvedValue({ blocked_user_ids: [] }),
      listSoundboard,
    });

    mock.dispatch("auth_ok", authOkEvent({ replay_source: "buffer" }));
    expect(listSoundboard).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    await Promise.resolve();
    soundboardStore.flush();
    expect(soundboardStore.getState().sounds).toEqual(CLIPS);
  });

  it("replaces catalog on soundboard_update and forwards soundboard_played lazily", async () => {
    mock.dispatch("soundboard_update", { sounds: CLIPS });
    soundboardStore.flush();
    expect(soundboardStore.getState().sounds).toEqual(CLIPS);

    const played = {
      channel_id: 10,
      user_id: 42,
      sound_id: 1,
      name: "Horn",
      emoji: "📣",
      volume: 100,
      duration_ms: 900,
      url: "/api/v1/soundboard/1/audio",
    };
    mock.dispatch("soundboard_played", played);
    await vi.waitFor(() => expect(playerMock).toHaveBeenCalledWith(played));
  });

  it("shows a friendly toast when WsErrorCode.SOUNDBOARD_NOT_FOUND arrives", () => {
    mock.dispatch("error", {
      code: WsErrorCode.SOUNDBOARD_NOT_FOUND,
      message: "soundboard clip not found",
    });
    expectConsole("error", /\[dispatcher\] Server error/);
    expect(dispatcherMocks.mockShowToast).toHaveBeenCalledWith(
      "That soundboard clip no longer exists",
      "error",
    );
  });
});
