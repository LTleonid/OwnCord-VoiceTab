package ws

import (
	"context"
	"errors"
	"fmt"

	"github.com/J3vb/OwnCord/Server/permissions"
	"github.com/J3vb/OwnCord/Server/service"
)

type soundboardPlayRelay struct {
	chID  int64
	sound *service.SoundboardSound
}

// handleSoundboardPlayV2 validates voice membership, speaking rights (without
// blocking local self-mute and without click cooldown), and loads the clip so
// the applier can relay soundboard_played to everyone in the channel.
func handleSoundboardPlayV2(ctx context.Context, cmd Command, info ClientInfo, deps any) Result {
	d := deps.(VoiceDeps)
	sbCmd := cmd.(SoundboardPlayCmd)

	if info.VoiceChannelID == 0 {
		return Result{Error: ClientError{Code: ErrCodeVoiceError, Message: "not in a voice channel"}}
	}
	if d.Soundboard == nil {
		return Result{Error: ClientError{Code: ErrCodeVoiceError, Message: "soundboard is unavailable"}}
	}

	state, err := d.Voice.State(ctx, info.UserID)
	if err != nil {
		return Result{Error: fmt.Errorf("soundboard_play state: %w", err)}
	}
	if state == nil || state.ChannelID != info.VoiceChannelID {
		return Result{Error: ClientError{Code: ErrCodeVoiceError, Message: "not in a voice channel"}}
	}
	if state.ServerDeafened {
		return Result{Error: ClientError{Code: ErrCodeServerDeafened, Message: "you were deafened by a moderator"}}
	}
	if state.ServerMuted {
		return Result{Error: ClientError{Code: ErrCodeServerMuted, Message: "you were muted by a moderator"}}
	}

	ch, err := d.Reader.GetChannel(ctx, info.VoiceChannelID)
	if err != nil {
		return Result{Error: fmt.Errorf("soundboard_play channel: %w", err)}
	}
	if ch == nil {
		return Result{Error: ClientError{Code: ErrCodeVoiceError, Message: "voice channel not found"}}
	}
	if ch.AFK {
		return Result{Error: ClientError{Code: ErrCodeForbidden, Message: "cannot play soundboard in the AFK channel"}}
	}

	sub, err := channelSubject(ctx, d.Reader, d.Permissions, d.PermSvc, info.UserID, ch, true)
	if err != nil {
		return Result{Error: fmt.Errorf("soundboard_play subject: %w", err)}
	}
	if sub.TimedOut {
		return Result{Error: ClientError{Code: ErrCodeTimedOut, Message: "you are timed out"}}
	}
	if stayErr := permissions.CanStayInVoice(sub); stayErr != nil {
		return Result{Error: joinDenial(stayErr)}
	}
	if !voiceMicrophoneAllowed(sub.Has(permissions.SpeakVoice), state) {
		return Result{Error: ClientError{Code: ErrCodeForbidden, Message: "missing SPEAK_VOICE permission"}}
	}

	sound, err := d.Soundboard.Get(ctx, sbCmd.SoundID)
	if err != nil {
		if errors.Is(err, service.ErrNotFound) {
			return Result{Error: ClientError{Code: ErrCodeSoundboardNotFound, Message: "soundboard clip not found"}}
		}
		return Result{Error: fmt.Errorf("soundboard_play get clip: %w", err)}
	}

	return Result{RelaySoundboardPlay: &soundboardPlayRelay{
		chID:  info.VoiceChannelID,
		sound: sound,
	}}
}
