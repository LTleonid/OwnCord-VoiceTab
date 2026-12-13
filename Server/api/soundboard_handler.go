package api

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/httperr"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// SoundboardBroadcaster is the slice of the hub the soundboard routes need:
// after every mutation the full set is pushed to all clients.
type SoundboardBroadcaster interface {
	BroadcastSoundboardUpdate(list []*service.SoundboardSound)
}

// soundboardResponse is the member-facing JSON shape; StoredAs stays server-side.
type soundboardResponse struct {
	ID         int64   `json:"id"`
	Name       string  `json:"name"`
	Emoji      *string `json:"emoji"`
	Volume     int64   `json:"volume"`
	DurationMs int64   `json:"duration_ms"`
	URL        string  `json:"url"`
}

func toSoundboardResponse(s *service.SoundboardSound) soundboardResponse {
	return soundboardResponse{
		ID:         s.ID,
		Name:       s.Name,
		Emoji:      s.Emoji,
		Volume:     s.Volume,
		DurationMs: s.DurationMs,
		URL:        service.SoundboardAudioURL(s.ID),
	}
}

func toSoundboardResponses(list []*service.SoundboardSound) []soundboardResponse {
	out := make([]soundboardResponse, 0, len(list))
	for _, s := range list {
		if s == nil {
			continue
		}
		out = append(out, toSoundboardResponse(s))
	}
	return out
}

// MountSoundboardRoutes registers the voice soundboard endpoints; all require
// authentication. POST, PATCH and DELETE are gated on MANAGE_SERVER inside
// SoundboardService.
func MountSoundboardRoutes(r chi.Router, svc *service.Services, store FileStore, limiter *auth.RateLimiter, broadcaster SoundboardBroadcaster) {
	r.Route("/api/v1/soundboard", func(r chi.Router) {
		r.Use(AuthMiddleware(svc.Sessions))
		r.With(compressJSON).Get("/", handleListSoundboard(svc))
		r.Get("/{id}/audio", handleServeSoundboardAudio(svc, store))
		r.Post("/", handleCreateSoundboard(svc, store, limiter, broadcaster))
		r.With(MaxBodySize(soundboardPatchMaxBodySize)).
			Patch("/{id}", handleUpdateSoundboard(svc, broadcaster))
		r.Delete("/{id}", handleDeleteSoundboard(svc, store, broadcaster))
	})
}

func soundboardIDParam(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, ok := pathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "invalid soundboard id")
		return 0, false
	}
	return id, true
}

func handleListSoundboard(svc *service.Services) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		list, err := svc.Soundboard.List(r.Context())
		if err != nil {
			writeServiceError(r.Context(), w, err)
			return
		}
		writeJSON(w, http.StatusOK, toSoundboardResponses(list))
	}
}

func handleCreateSoundboard(svc *service.Services, store FileStore, limiter *auth.RateLimiter, broadcaster SoundboardBroadcaster) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, ok := requireUser(w, r)
		if !ok {
			return
		}
		if err := svc.Soundboard.RequireManage(r.Context(), user.ID); err != nil {
			writeServiceError(r.Context(), w, err)
			return
		}
		if limiter != nil && !limiter.Allow(auth.Key("soundboard_upload", user.ID), soundboardUploadRateLimitPerMinute, time.Minute) {
			writeErr(w, http.StatusTooManyRequests, httperr.CodeRateLimited, "soundboard upload rate limit exceeded, try again later")
			return
		}

		fileCap := int64(uploadMaxBodySize)
		if svc.Uploads != nil {
			if maxBytes := svc.Uploads.MaxUploadBytes(); maxBytes > 0 {
				fileCap = maxBytes
			}
		}
		parsed, ok := parseSoundboardCreateRequest(w, r, uploadBodyCap(fileCap))
		if !ok {
			return
		}
		defer func() {
			_ = parsed.file.Close()
			if r.MultipartForm != nil {
				_ = r.MultipartForm.RemoveAll()
			}
		}()

		if svc.Uploads == nil {
			writeErr(w, http.StatusInternalServerError, httperr.CodeInternalError, "upload service unavailable")
			return
		}
		res, err := svc.Uploads.ReserveHeadroom(r.Context(), parsed.size)
		if err != nil {
			writeStorageSaveError(w, err, "soundboard upload")
			return
		}
		defer res.Settle(r.Context())

		storedAs := uuid.New().String()
		if _, saveErr := saveReserved(r.Context(), res, store, storedAs, parsed.file); saveErr != nil {
			writeStorageSaveError(w, saveErr, "soundboard upload")
			return
		}

		created, err := svc.Soundboard.Create(r.Context(), user.ID, parsed.name, parsed.rawEmoji, parsed.volume, parsed.durationMs, storedAs, parsed.mimeType)
		if err != nil {
			if delErr := store.Delete(storedAs); delErr != nil {
				slog.Error("failed to clean up orphaned soundboard file", "stored_as", storedAs, "error", delErr)
			}
			writeServiceError(r.Context(), w, err)
			return
		}
		res.Commit()

		broadcastSoundboardSet(r.Context(), svc, broadcaster)
		writeJSON(w, http.StatusCreated, toSoundboardResponse(created))
	}
}

type soundboardPatch struct {
	Name   *string `json:"name"`
	Emoji  *string `json:"emoji"`
	Volume *int64  `json:"volume"`
}

func handleUpdateSoundboard(svc *service.Services, broadcaster SoundboardBroadcaster) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, ok := requireUser(w, r)
		if !ok {
			return
		}
		id, idOK := soundboardIDParam(w, r)
		if !idOK {
			return
		}
		if err := svc.Soundboard.RequireManage(r.Context(), user.ID); err != nil {
			writeServiceError(r.Context(), w, err)
			return
		}
		var in soundboardPatch
		if !decodeJSON(w, r, &in) {
			return
		}
		current, err := svc.Soundboard.Get(r.Context(), id)
		if err != nil {
			writeServiceError(r.Context(), w, err)
			return
		}
		name, emoji, volume := current.Name, "", current.Volume
		if current.Emoji != nil {
			emoji = *current.Emoji
		}
		if in.Name != nil {
			name = *in.Name
		}
		if in.Emoji != nil {
			emoji = *in.Emoji
		}
		if in.Volume != nil {
			volume = *in.Volume
		}
		updated, err := svc.Soundboard.Update(r.Context(), user.ID, id, name, emoji, volume)
		if err != nil {
			writeServiceError(r.Context(), w, err)
			return
		}
		broadcastSoundboardSet(r.Context(), svc, broadcaster)
		writeJSON(w, http.StatusOK, toSoundboardResponse(updated))
	}
}

func handleDeleteSoundboard(svc *service.Services, store FileStore, broadcaster SoundboardBroadcaster) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, ok := requireUser(w, r)
		if !ok {
			return
		}
		id, idOK := soundboardIDParam(w, r)
		if !idOK {
			return
		}
		removed, err := svc.Soundboard.Delete(r.Context(), user.ID, id)
		if err != nil {
			writeServiceError(r.Context(), w, err)
			return
		}
		removeSoundboardFile(store, removed)
		broadcastSoundboardSet(r.Context(), svc, broadcaster)
		w.WriteHeader(http.StatusNoContent)
	}
}

func removeSoundboardFile(store FileStore, removed *service.SoundboardSound) {
	if err := store.Delete(removed.StoredAs); err != nil {
		slog.Warn("failed to remove soundboard file", "stored_as", removed.StoredAs, "error", err)
	}
}

func broadcastSoundboardSet(ctx context.Context, svc *service.Services, broadcaster SoundboardBroadcaster) {
	if broadcaster == nil {
		return
	}
	list, err := svc.Soundboard.List(context.WithoutCancel(ctx))
	if err != nil {
		slog.Error("failed to load soundboard for broadcast", "error", err)
		return
	}
	broadcaster.BroadcastSoundboardUpdate(list)
}

func handleServeSoundboardAudio(svc *service.Services, store FileStore) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := pathID(r, "id")
		if !ok {
			http.NotFound(w, r)
			return
		}
		s, err := svc.Soundboard.Get(r.Context(), id)
		if err != nil {
			if errors.Is(err, service.ErrNotFound) {
				http.NotFound(w, r)
				return
			}
			writeServiceError(r.Context(), w, err)
			return
		}
		f, err := store.Open(s.StoredAs)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close() //nolint:errcheck

		w.Header().Set("Content-Type", s.MimeType)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Disposition", "inline")
		w.Header().Set("Cache-Control", "private, max-age=86400, immutable")

		var modTime time.Time
		if info, statErr := f.Stat(); statErr == nil {
			modTime = info.ModTime()
		}
		http.ServeContent(w, r, "soundboard", modTime, f)
	}
}
