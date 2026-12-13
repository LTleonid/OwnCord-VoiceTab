package ws

import "github.com/J3vb/OwnCord/Server/service"

// soundboardInfo is the client-facing shape of one voice soundboard clip.
type soundboardInfo struct {
	ID         int64   `json:"id"`
	Name       string  `json:"name"`
	Emoji      *string `json:"emoji"`
	Volume     int64   `json:"volume"`
	DurationMs int64   `json:"duration_ms"`
	URL        string  `json:"url"`
}

// soundboardUpdatePayload carries the whole soundboard set so deletes or
// renames never leave stale clips in connected clients.
type soundboardUpdatePayload struct {
	Sounds []soundboardInfo `json:"sounds"`
}

// buildSoundboardUpdate constructs a soundboard_update broadcast carrying the
// full soundboard clip list.
func buildSoundboardUpdate(list []*service.SoundboardSound) []byte {
	flat := make([]soundboardInfo, 0, len(list))
	for _, s := range list {
		if s == nil {
			continue
		}
		flat = append(flat, soundboardInfo{
			ID:         s.ID,
			Name:       s.Name,
			Emoji:      s.Emoji,
			Volume:     s.Volume,
			DurationMs: s.DurationMs,
			URL:        service.SoundboardAudioURL(s.ID),
		})
	}
	return buildJSON(wsMsg{
		Type:    MsgTypeSoundboardUpdate,
		Payload: soundboardUpdatePayload{Sounds: flat},
	})
}

// BroadcastSoundboardUpdate pushes the updated soundboard clip set to all
// connected clients.
func (h *Hub) BroadcastSoundboardUpdate(list []*service.SoundboardSound) {
	if h == nil {
		return
	}
	h.BroadcastToAll(buildSoundboardUpdate(list))
}

type soundboardPlayedPayload struct {
	ChannelID  int64   `json:"channel_id"`
	UserID     int64   `json:"user_id"`
	SoundID    int64   `json:"sound_id"`
	Name       string  `json:"name"`
	Emoji      *string `json:"emoji"`
	Volume     int64   `json:"volume"`
	DurationMs int64   `json:"duration_ms"`
	URL        string  `json:"url"`
}

func buildSoundboardPlayed(channelID, userID int64, s *service.SoundboardSound) []byte {
	return buildJSON(wsMsg{
		Type: MsgTypeSoundboardPlayed,
		Payload: soundboardPlayedPayload{
			ChannelID:  channelID,
			UserID:     userID,
			SoundID:    s.ID,
			Name:       s.Name,
			Emoji:      s.Emoji,
			Volume:     s.Volume,
			DurationMs: s.DurationMs,
			URL:        service.SoundboardAudioURL(s.ID),
		},
	})
}
