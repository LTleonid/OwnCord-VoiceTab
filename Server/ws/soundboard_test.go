package ws_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/permissions"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/J3vb/OwnCord/Server/ws"
)

func newSoundboardHub(t *testing.T) (*ws.Hub, *db.DB, *service.Services) {
	t.Helper()
	database := openMigratedDB(t)
	limiter := auth.NewRateLimiter()
	svc := service.New(database, limiter)
	lk := healthyLiveKitClient(t)
	hub := newTestHubWith(t, ws.HubOptions{
		DB:       database,
		Limiter:  limiter,
		Services: svc,
		LiveKit:  lk,
	})
	go hub.Run()
	t.Cleanup(func() { hub.Stop() })
	return hub, database, svc
}

func seedSoundboardClip(t *testing.T, svc *service.Services, ownerID int64, name, emoji string, volume, durationMs int64) *service.SoundboardSound {
	t.Helper()
	s, err := svc.Soundboard.Create(context.Background(), ownerID, name, emoji, volume, durationMs, "stored-uuid-"+name, "audio/ogg")
	if err != nil {
		t.Fatalf("Soundboard.Create(%q): %v", name, err)
	}
	return s
}

func soundboardPlayMsg(id string, soundID int64) []byte {
	raw, _ := json.Marshal(map[string]any{
		"type":    ws.MsgTypeSoundboardPlay,
		"id":      id,
		"payload": map[string]any{"sound_id": soundID},
	})
	return raw
}

func collectMsgType(t *testing.T, ch <-chan []byte, msgType string, d time.Duration) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, raw := range drainChanTimeout(ch, d) {
		if extractType(t, raw) != msgType {
			continue
		}
		var env struct {
			Payload map[string]any `json:"payload"`
		}
		mustUnmarshal(t, raw, &env)
		out = append(out, env.Payload)
	}
	return out
}

func firstErrorCode(t *testing.T, ch <-chan []byte, reqID string) string {
	t.Helper()
	deadline := time.Now().Add(waitTimeout)
	for time.Now().Before(deadline) {
		select {
		case raw := <-ch:
			var env struct {
				Type    string `json:"type"`
				ID      string `json:"id"`
				Payload struct {
					Code string `json:"code"`
				} `json:"payload"`
			}
			if json.Unmarshal(raw, &env) == nil && env.Type == ws.MsgTypeError && (reqID == "" || env.ID == reqID) {
				return env.Payload.Code
			}
		case <-time.After(10 * time.Millisecond):
		}
	}
	t.Fatalf("timed out waiting for error frame (reqID=%q)", reqID)
	return ""
}

func joinSoundboardVoice(t *testing.T, hub *ws.Hub, c *ws.Client, send <-chan []byte, chID int64) {
	t.Helper()
	hub.HandleMessageForTest(c, voiceJoinMsg(chID))
	if receiveMsgOfType(send, ws.MsgTypeVoiceToken, waitTimeout) == nil {
		t.Fatalf("did not receive voice_token joining channel %d", chID)
	}
	drainChan(send)
}

func TestReady_AdvertisesSoundboardCapability(t *testing.T) {
	hub, database, _ := newSoundboardHub(t)
	user := seedVoiceOwner(t, database, "sb-cap-owner")
	raw, err := hub.LegacyReadyForTest(database, user.ID, nil)
	if err != nil {
		t.Fatalf("LegacyReadyForTest: %v", err)
	}
	var env struct {
		Payload struct {
			Capabilities map[string]any `json:"capabilities"`
		} `json:"payload"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatalf("unmarshal ready: %v", err)
	}
	if env.Payload.Capabilities["soundboard"] != true {
		t.Errorf("capabilities.soundboard = %v, want true", env.Payload.Capabilities["soundboard"])
	}

	bareHub, bareDB := newVoiceHub(t)
	bareUser := seedVoiceOwner(t, bareDB, "sb-cap-bare")
	bareRaw, err := bareHub.LegacyReadyForTest(bareDB, bareUser.ID, nil)
	if err != nil {
		t.Fatalf("bare LegacyReadyForTest: %v", err)
	}
	var bareEnv struct {
		Payload struct {
			Capabilities map[string]any `json:"capabilities"`
		} `json:"payload"`
	}
	if err := json.Unmarshal(bareRaw, &bareEnv); err != nil {
		t.Fatalf("unmarshal bare ready: %v", err)
	}
	if bareEnv.Payload.Capabilities["soundboard"] != false {
		t.Errorf("bare capabilities.soundboard = %v, want false", bareEnv.Payload.Capabilities["soundboard"])
	}
}

func TestBroadcastSoundboardUpdate_ShapeAndEmptyArray(t *testing.T) {
	hub, database, _ := newSoundboardHub(t)
	user := seedVoiceOwner(t, database, "sb-bc-owner")
	_, send := connectClient(t, hub, user, 0, 16)
	drainChan(send)

	emoji := "📣"
	hub.BroadcastSoundboardUpdate([]*service.SoundboardSound{
		nil,
		{ID: 7, Name: "Horn", Emoji: &emoji, Volume: 85, DurationMs: 1400, StoredAs: "secret-uuid", MimeType: "audio/ogg"},
	})
	got := receiveMsgOfType(send, ws.MsgTypeSoundboardUpdate, waitTimeout)
	if got == nil {
		t.Fatal("expected soundboard_update frame")
	}
	raw, _ := json.Marshal(got)
	if s := string(raw); s == "" || !json.Valid(raw) {
		t.Fatalf("invalid payload: %s", s)
	}
	sounds, _ := got["sounds"].([]any)
	if len(sounds) != 1 {
		t.Fatalf("sounds = %v, want len 1", got["sounds"])
	}
	first := sounds[0].(map[string]any)
	if first["id"].(float64) != 7 || first["name"] != "Horn" || first["emoji"] != "📣" ||
		first["volume"].(float64) != 85 || first["duration_ms"].(float64) != 1400 ||
		first["url"] != "/api/v1/soundboard/7/audio" {
		t.Errorf("first sound = %+v", first)
	}
	if _, leaked := first["stored_as"]; leaked {
		t.Errorf("leaked stored_as: %+v", first)
	}

	hub.BroadcastSoundboardUpdate(nil)
	empty := receiveMsgOfType(send, ws.MsgTypeSoundboardUpdate, waitTimeout)
	if empty == nil {
		t.Fatal("expected empty soundboard_update frame")
	}
	arr, ok := empty["sounds"].([]any)
	if !ok || len(arr) != 0 {
		t.Errorf("empty sounds = %#v, want non-nil []", empty["sounds"])
	}
}

func TestSoundboardPlay_RelaySelfMuteAndNoCooldown(t *testing.T) {
	hub, database, svc := newSoundboardHub(t)
	chID := seedVoiceChan(t, database, "vc-sb-play")
	otherChID := seedVoiceChan(t, database, "vc-sb-other")
	alice := seedVoiceOwner(t, database, "sb-alice")
	bob := seedVoiceMember(t, database, "sb-bob")
	carol := seedVoiceMember(t, database, "sb-carol")
	dave := seedVoiceMember(t, database, "sb-dave")

	clip := seedSoundboardClip(t, svc, alice.ID, "Airhorn", "📣", 75, 1200)

	ca, sendA := connectClient(t, hub, alice, chID, 64)
	cb, sendB := connectClient(t, hub, bob, chID, 64)
	cc, sendC := connectClient(t, hub, carol, otherChID, 64)
	_, sendD := connectClient(t, hub, dave, 0, 64) // not in voice

	joinSoundboardVoice(t, hub, ca, sendA, chID)
	joinSoundboardVoice(t, hub, cb, sendB, chID)
	joinSoundboardVoice(t, hub, cc, sendC, otherChID)
	drainChan(sendA)
	drainChan(sendB)
	drainChan(sendC)
	drainChan(sendD)

	// Self-muted sender MUST still be allowed to play.
	hub.HandleMessageForTest(ca, envelope("voice_mute", map[string]any{"muted": true}))
	_ = receiveMsgOfType(sendB, ws.MsgTypeVoiceState, waitTimeout)
	drainChan(sendA)
	drainChan(sendB)

	hub.HandleMessageForTest(ca, soundboardPlayMsg("sb-1", clip.ID))

	gotA := receiveMsgOfType(sendA, ws.MsgTypeSoundboardPlayed, waitTimeout)
	gotB := receiveMsgOfType(sendB, ws.MsgTypeSoundboardPlayed, waitTimeout)
	if gotA == nil || gotB == nil {
		t.Fatalf("expected soundboard_played on sender (%v) and peer (%v)", gotA, gotB)
	}
	for _, p := range []map[string]any{gotA, gotB} {
		if p["channel_id"].(float64) != float64(chID) ||
			p["user_id"].(float64) != float64(alice.ID) ||
			p["sound_id"].(float64) != float64(clip.ID) ||
			p["name"] != "Airhorn" ||
			p["emoji"] != "📣" ||
			p["volume"].(float64) != 75 ||
			p["duration_ms"].(float64) != 1200 ||
			p["url"] != service.SoundboardAudioURL(clip.ID) {
			t.Errorf("soundboard_played payload = %+v", p)
		}
	}
	if other := collectMsgType(t, sendC, ws.MsgTypeSoundboardPlayed, 60*time.Millisecond); len(other) != 0 {
		t.Errorf("other voice channel received soundboard_played: %+v", other)
	}
	if nonVoice := collectMsgType(t, sendD, ws.MsgTypeSoundboardPlayed, 60*time.Millisecond); len(nonVoice) != 0 {
		t.Errorf("non-voice client received soundboard_played: %+v", nonVoice)
	}

	// No cooldown: rapid repeated clicks succeed.
	const burst = 15
	for i := range burst {
		hub.HandleMessageForTest(ca, soundboardPlayMsg("sb-burst", clip.ID))
		_ = i
	}
	if played := collectMsgType(t, sendB, ws.MsgTypeSoundboardPlayed, 300*time.Millisecond); len(played) != burst {
		t.Errorf("burst count = %d, want %d (must have no click cooldown)", len(played), burst)
	}
}

func TestSoundboardPlay_RefusalGates(t *testing.T) {
	ctx := context.Background()
	hub, database, svc := newSoundboardHub(t)
	chID := seedVoiceChan(t, database, "vc-sb-gates")
	afkChID := seedVoiceChan(t, database, "vc-sb-afk")
	if _, err := database.SetAFKChannel(ctx, &afkChID); err != nil {
		t.Fatalf("SetAFKChannel: %v", err)
	}

	owner := seedVoiceOwner(t, database, "sb-gate-owner")
	clip := seedSoundboardClip(t, svc, owner.ID, "Bell", "", 100, 500)

	// 1. Not in voice -> error.
	cOut, sendOut := connectClient(t, hub, owner, chID, 16)
	drainChan(sendOut)
	hub.HandleMessageForTest(cOut, soundboardPlayMsg("out", clip.ID))
	if code := firstErrorCode(t, sendOut, "out"); code != ws.ErrCodeVoiceError {
		t.Errorf("not in voice error = %q, want %s", code, ws.ErrCodeVoiceError)
	}

	// 2. Unknown / deleted clip -> SOUNDBOARD_NOT_FOUND.
	joinSoundboardVoice(t, hub, cOut, sendOut, chID)
	hub.HandleMessageForTest(cOut, soundboardPlayMsg("missing", 999999))
	if code := firstErrorCode(t, sendOut, "missing"); code != ws.ErrCodeSoundboardNotFound {
		t.Errorf("missing clip error = %q, want %s", code, ws.ErrCodeSoundboardNotFound)
	}

	// 3. Server muted -> SERVER_MUTED.
	if matched, err := database.SetVoiceServerMute(ctx, owner.ID, chID, true); err != nil || !matched {
		t.Fatalf("SetVoiceServerMute: %v, %v", matched, err)
	}
	hub.HandleMessageForTest(cOut, soundboardPlayMsg("smuted", clip.ID))
	if code := firstErrorCode(t, sendOut, "smuted"); code != ws.ErrCodeServerMuted {
		t.Errorf("server muted error = %q, want %s", code, ws.ErrCodeServerMuted)
	}
	_, _ = database.SetVoiceServerMute(ctx, owner.ID, chID, false)

	// 4. Server deafened -> SERVER_DEAFENED.
	if matched, err := database.SetVoiceServerDeafen(ctx, owner.ID, chID, true); err != nil || !matched {
		t.Fatalf("SetVoiceServerDeafen: %v, %v", matched, err)
	}
	hub.HandleMessageForTest(cOut, soundboardPlayMsg("sdeaf", clip.ID))
	if code := firstErrorCode(t, sendOut, "sdeaf"); code != ws.ErrCodeServerDeafened {
		t.Errorf("server deafened error = %q, want %s", code, ws.ErrCodeServerDeafened)
	}
	_, _ = database.SetVoiceServerDeafen(ctx, owner.ID, chID, false)

	// 5. AFK channel -> FORBIDDEN.
	afkUser := seedVoiceMember(t, database, "sb-afk-member")
	cAfk, sendAfk := connectClient(t, hub, afkUser, afkChID, 16)
	joinSoundboardVoice(t, hub, cAfk, sendAfk, afkChID)
	hub.HandleMessageForTest(cAfk, soundboardPlayMsg("afk", clip.ID))
	if code := firstErrorCode(t, sendAfk, "afk"); code != ws.ErrCodeForbidden {
		t.Errorf("afk channel error = %q, want %s", code, ws.ErrCodeForbidden)
	}

	// 6. Missing SPEAK_VOICE -> FORBIDDEN.
	noSpeakRole, err := database.CreateRole(ctx, "no-speak", nil, permissions.ReadMessages|permissions.ConnectVoice, 1, false, false)
	if err != nil {
		t.Fatalf("CreateRole: %v", err)
	}
	noSpeak := seedUserWithRole(t, database, "sb-nospeak", int(noSpeakRole.ID))
	cNS, sendNS := connectClient(t, hub, noSpeak, chID, 16)
	joinSoundboardVoice(t, hub, cNS, sendNS, chID)
	hub.HandleMessageForTest(cNS, soundboardPlayMsg("nospeak", clip.ID))
	if code := firstErrorCode(t, sendNS, "nospeak"); code != ws.ErrCodeForbidden {
		t.Errorf("missing SPEAK_VOICE error = %q, want %s", code, ws.ErrCodeForbidden)
	}

	// 7. Timed out -> TIMED_OUT.
	toUser := seedVoiceMember(t, database, "sb-timeout")
	cTO, sendTO := connectClient(t, hub, toUser, chID, 16)
	joinSoundboardVoice(t, hub, cTO, sendTO, chID)
	if _, _, err := database.TimeoutUser(ctx, toUser.ID, owner.ID, nil, "quiet", time.Now().Add(time.Hour)); err != nil {
		t.Fatalf("TimeoutUser: %v", err)
	}
	if err := svc.Permissions.RefreshTimeouts(ctx); err != nil {
		t.Fatalf("RefreshTimeouts: %v", err)
	}
	hub.HandleMessageForTest(cTO, soundboardPlayMsg("timedout", clip.ID))
	if code := firstErrorCode(t, sendTO, "timedout"); code != ws.ErrCodeTimedOut {
		t.Errorf("timed out error = %q, want %s", code, ws.ErrCodeTimedOut)
	}
}
