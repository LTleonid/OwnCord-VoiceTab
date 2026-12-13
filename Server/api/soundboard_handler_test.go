package api_test

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/J3vb/OwnCord/Server/api"
	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/J3vb/OwnCord/Server/storage"
	"github.com/go-chi/chi/v5"
)

type recordingSoundboardBroadcaster struct {
	mu    sync.Mutex
	calls [][]*service.SoundboardSound
}

func (b *recordingSoundboardBroadcaster) BroadcastSoundboardUpdate(list []*service.SoundboardSound) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.calls = append(b.calls, list)
}

func (b *recordingSoundboardBroadcaster) count() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.calls)
}

type soundboardHarness struct {
	router      http.Handler
	database    *db.DB
	svc         *service.Services
	store       *storage.Storage
	dir         string
	broadcaster *recordingSoundboardBroadcaster
	ownerToken  string
	adminToken  string
	memberToken string
}

func newSoundboardHarnessWithLimiter(t *testing.T, limiter *auth.RateLimiter) *soundboardHarness {
	t.Helper()
	database := openMigratedDB(t)
	pinGateRoles(t, database)

	dir := t.TempDir()
	store, err := storage.New(dir, 10)
	if err != nil {
		t.Fatalf("storage.New: %v", err)
	}
	h := &soundboardHarness{
		database:    database,
		store:       store,
		dir:         dir,
		broadcaster: &recordingSoundboardBroadcaster{},
	}
	h.svc = service.New(database, auth.NewRateLimiter())
	r := chi.NewRouter()
	api.MountSoundboardRoutes(r, h.svc, store, limiter, h.broadcaster)
	h.router = r

	h.ownerToken, h.adminToken, h.memberToken = seedGatePrincipals(t, database)
	return h
}

func newSoundboardHarness(t *testing.T) *soundboardHarness {
	t.Helper()
	return newSoundboardHarnessWithLimiter(t, nil)
}

func (h *soundboardHarness) do(t *testing.T, method, path, token string, body *bytes.Buffer, contentType string) *httptest.ResponseRecorder {
	t.Helper()
	return doBody(h.router, method, path, token, body, contentType)
}

func (h *soundboardHarness) uploadFields(t *testing.T, token string, fields map[string]string, fileBytes []byte) *httptest.ResponseRecorder {
	t.Helper()
	body := &bytes.Buffer{}
	w := multipart.NewWriter(body)
	for k, v := range fields {
		if err := w.WriteField(k, v); err != nil {
			t.Fatalf("WriteField %q: %v", k, err)
		}
	}
	if fileBytes != nil {
		part, err := w.CreateFormFile("file", "clip.bin")
		if err != nil {
			t.Fatalf("CreateFormFile: %v", err)
		}
		if _, err := part.Write(fileBytes); err != nil {
			t.Fatalf("Write: %v", err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	return h.do(t, http.MethodPost, "/api/v1/soundboard", token, body, w.FormDataContentType())
}

func (h *soundboardHarness) upload(t *testing.T, token, name, emoji string, volume, durationMs string, fileBytes []byte) *httptest.ResponseRecorder {
	t.Helper()
	fields := map[string]string{}
	if name != "" {
		fields["name"] = name
	}
	if emoji != "" {
		fields["emoji"] = emoji
	}
	if volume != "" {
		fields["volume"] = volume
	}
	if durationMs != "" {
		fields["duration_ms"] = durationMs
	}
	return h.uploadFields(t, token, fields, fileBytes)
}

func (h *soundboardHarness) patch(t *testing.T, token string, id int64, body string) *httptest.ResponseRecorder {
	t.Helper()
	return h.do(t, http.MethodPatch, fmt.Sprintf("/api/v1/soundboard/%d", id), token, bytes.NewBufferString(body), "application/json")
}

func (h *soundboardHarness) storedFiles(t *testing.T) int {
	t.Helper()
	entries, err := os.ReadDir(h.dir)
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	return len(entries)
}

type soundboardJSON struct {
	ID         int64   `json:"id"`
	Name       string  `json:"name"`
	Emoji      *string `json:"emoji"`
	Volume     int64   `json:"volume"`
	DurationMs int64   `json:"duration_ms"`
	URL        string  `json:"url"`
}

func decodeSoundboard(t *testing.T, rec *httptest.ResponseRecorder) soundboardJSON {
	t.Helper()
	var s soundboardJSON
	if err := json.Unmarshal(rec.Body.Bytes(), &s); err != nil {
		t.Fatalf("unmarshal %q: %v", rec.Body.String(), err)
	}
	return s
}

func wavClipBytes(byteRate uint32, dataLen uint32) []byte {
	total := 12 + 8 + 16 + 8 + int(dataLen)
	buf := make([]byte, total)
	copy(buf[0:4], "RIFF")
	binary.LittleEndian.PutUint32(buf[4:8], uint32(total-8))
	copy(buf[8:12], "WAVE")
	copy(buf[12:16], "fmt ")
	binary.LittleEndian.PutUint32(buf[16:20], 16)
	binary.LittleEndian.PutUint16(buf[20:22], 1)
	binary.LittleEndian.PutUint16(buf[22:24], 1)
	binary.LittleEndian.PutUint32(buf[24:28], 8000)
	binary.LittleEndian.PutUint32(buf[28:32], byteRate)
	binary.LittleEndian.PutUint16(buf[32:34], 1)
	binary.LittleEndian.PutUint16(buf[34:36], 8)
	copy(buf[36:40], "data")
	binary.LittleEndian.PutUint32(buf[40:44], dataLen)
	return buf
}

func oggClipBytes() []byte {
	b := make([]byte, 32)
	copy(b[0:4], "OggS")
	return b
}

func webmClipBytes() []byte {
	return []byte{0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84, 'w', 'e', 'b', 'm', 0x42, 0x87, 0x81, 0x02}
}

func mp3ID3ClipBytes() []byte {
	b := make([]byte, 32)
	copy(b[0:3], "ID3")
	b[3] = 0x03
	return b
}

func mp3SyncClipBytes() []byte {
	return []byte{0xFF, 0xFB, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00}
}

func TestSoundboardList_AuthAndMembersRead(t *testing.T) {
	t.Parallel()
	h := newSoundboardHarness(t)

	if rec := h.do(t, http.MethodGet, "/api/v1/soundboard", "", nil, ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("anon status = %d, want 401", rec.Code)
	}
	rec := h.do(t, http.MethodGet, "/api/v1/soundboard", h.memberToken, nil, "")
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != "[]" {
		t.Fatalf("empty status=%d body=%q, want 200 []", rec.Code, rec.Body.String())
	}

	if rec := h.upload(t, h.ownerToken, "Сигнал", "🔔", "80", "1200", oggClipBytes()); rec.Code != http.StatusCreated {
		t.Fatalf("create 1 status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec := h.upload(t, h.ownerToken, "alpha", "", "", "", mp3SyncClipBytes()); rec.Code != http.StatusCreated {
		t.Fatalf("create 2 status=%d body=%s", rec.Code, rec.Body.String())
	}

	rec = h.do(t, http.MethodGet, "/api/v1/soundboard", h.memberToken, nil, "")
	requireStatus(t, rec, http.StatusOK)
	var list []soundboardJSON
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(list) != 2 {
		t.Fatalf("len = %d, want 2", len(list))
	}
	if list[0].Name != "alpha" || list[0].Emoji != nil || list[0].Volume != 100 || list[0].DurationMs != 0 {
		t.Errorf("list[0] = %+v, unexpected", list[0])
	}
	if list[1].Name != "Сигнал" || list[1].Emoji == nil || *list[1].Emoji != "🔔" || list[1].Volume != 80 || list[1].DurationMs != 1200 {
		t.Errorf("list[1] = %+v, unexpected", list[1])
	}
	if want := fmt.Sprintf("/api/v1/soundboard/%d/audio", list[1].ID); list[1].URL != want {
		t.Errorf("url = %q, want %q", list[1].URL, want)
	}
}

func TestSoundboardUpload_PermissionsAndFormats(t *testing.T) {
	t.Parallel()
	h := newSoundboardHarness(t)

	if rec := h.upload(t, h.memberToken, "Airhorn", "", "", "", oggClipBytes()); rec.Code != http.StatusForbidden {
		t.Fatalf("member status = %d, want 403 (%s)", rec.Code, rec.Body.String())
	}
	if rec := h.upload(t, "", "Airhorn", "", "", "", oggClipBytes()); rec.Code != http.StatusUnauthorized {
		t.Fatalf("anon status = %d, want 401", rec.Code)
	}
	if h.broadcaster.count() != 0 || h.storedFiles(t) != 0 {
		t.Fatalf("rejected uploads modified state")
	}

	ok := map[string][]byte{
		"wav":     wavClipBytes(8000, 16000), // 2000ms
		"ogg":     oggClipBytes(),
		"webm":    webmClipBytes(),
		"mp3id3":  mp3ID3ClipBytes(),
		"mp3sync": mp3SyncClipBytes(),
	}
	for name, data := range ok {
		rec := h.upload(t, h.adminToken, name, "", "", "", data)
		if rec.Code != http.StatusCreated {
			t.Fatalf("%s upload status=%d body=%s", name, rec.Code, rec.Body.String())
		}
		if name == "wav" {
			got := decodeSoundboard(t, rec)
			if got.DurationMs != 2000 {
				t.Errorf("wav duration_ms = %d, want 2000", got.DurationMs)
			}
		}
	}

	before := h.storedFiles(t)
	bad := map[string][]byte{
		"text":    []byte("not audio at all"),
		"png":     pngBytes(t, 16, 16),
		"riffweb": []byte("RIFF\x10\x00\x00\x00WEBP"),
		"matrosk": []byte{0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x82, 0x88, 'm', 'a', 't', 'r', 'o', 's', 'k', 'a'},
		"empty":   {},
	}
	for name, data := range bad {
		rec := h.upload(t, h.ownerToken, "bad_"+name, "", "", "", data)
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "MP3, OGG, WAV or WebM") {
			t.Errorf("%s: status=%d body=%q, want 400 with mime refusal", name, rec.Code, rec.Body.String())
		}
	}
	if h.storedFiles(t) != before {
		t.Errorf("invalid uploads leaked files: before=%d after=%d", before, h.storedFiles(t))
	}
}

func TestSoundboardUpload_ValidationAndNoCountCap(t *testing.T) {
	t.Parallel()
	h := newSoundboardHarness(t)

	// WAV > 15s is rejected via parsed WAV header.
	longWAV := wavClipBytes(1000, 15001)
	if rec := h.upload(t, h.ownerToken, "TooLongWAV", "", "", "", longWAV); rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "15 seconds") {
		t.Fatalf("long wav status=%d body=%q", rec.Code, rec.Body.String())
	}
	// Form duration_ms > 15000 rejected.
	if rec := h.upload(t, h.ownerToken, "TooLongForm", "", "", "15001", oggClipBytes()); rec.Code != http.StatusBadRequest {
		t.Fatalf("long form duration status=%d body=%q", rec.Code, rec.Body.String())
	}
	// Bad volumes rejected.
	for _, badVol := range []string{"9", "101", "-1", "loud"} {
		if rec := h.upload(t, h.ownerToken, "BadVol", "", badVol, "", oggClipBytes()); rec.Code != http.StatusBadRequest {
			t.Errorf("volume %q status=%d, want 400", badVol, rec.Code)
		}
	}
	// Bad names / emojis rejected.
	for _, badName := range []string{"a", strings.Repeat("a", 33), "bad.dot", "bad!"} {
		if rec := h.upload(t, h.ownerToken, badName, "", "", "", oggClipBytes()); rec.Code != http.StatusBadRequest {
			t.Errorf("name %q status=%d, want 400", badName, rec.Code)
		}
	}
	if rec := h.upload(t, h.ownerToken, "BadEmoji", "not-emoji", "", "", oggClipBytes()); rec.Code != http.StatusBadRequest {
		t.Errorf("bad emoji status=%d, want 400", rec.Code)
	}
	if h.storedFiles(t) != 0 {
		t.Fatalf("validation failures left %d files", h.storedFiles(t))
	}

	// Duplicate case-insensitive name returns 409 without leaking an orphan file.
	if rec := h.upload(t, h.ownerToken, "Звонок", "", "", "", oggClipBytes()); rec.Code != http.StatusCreated {
		t.Fatalf("initial status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec := h.upload(t, h.ownerToken, "звонок", "", "", "", oggClipBytes()); rec.Code != http.StatusConflict {
		t.Fatalf("duplicate Cyrillic status=%d body=%s, want 409", rec.Code, rec.Body.String())
	}
	if h.storedFiles(t) != 1 {
		t.Errorf("stored files = %d, want 1 (orphan cleanup check)", h.storedFiles(t))
	}

	// No count cap: 55 clips succeed cleanly.
	for i := range 55 {
		rec := h.upload(t, h.ownerToken, fmt.Sprintf("Clip %02d", i), "", "", "", mp3SyncClipBytes())
		if rec.Code != http.StatusCreated {
			t.Fatalf("clip %d status=%d body=%s", i, rec.Code, rec.Body.String())
		}
	}
}

func TestSoundboardUpload_RateLimitAndLargeBody(t *testing.T) {
	t.Parallel()
	h := newSoundboardHarnessWithLimiter(t, auth.NewRateLimiter())
	for i := range 10 {
		rec := h.upload(t, h.ownerToken, fmt.Sprintf("RL %d", i), "", "", "", oggClipBytes())
		if rec.Code != http.StatusCreated {
			t.Fatalf("upload %d status=%d body=%s", i, rec.Code, rec.Body.String())
		}
	}
	rec := h.upload(t, h.ownerToken, "RL 10", "", "", "", oggClipBytes())
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("11th upload status=%d, want 429", rec.Code)
	}

	// Over 1 MiB audio body allowed by soundboard handler (1.5 MiB WAV under 15s at high byteRate).
	h2 := newSoundboardHarness(t)
	bigWAV := wavClipBytes(400000, 1_400_000) // ~3.5s
	rec = h2.upload(t, h2.ownerToken, "BigClip", "", "", "", bigWAV)
	if rec.Code != http.StatusCreated {
		t.Fatalf(">1 MiB WAV upload status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestSoundboardServePatchAndDelete(t *testing.T) {
	t.Parallel()
	h := newSoundboardHarness(t)

	clip := webmClipBytes()
	rec := h.upload(t, h.ownerToken, "Drumroll", "🥁", "75", "900", clip)
	requireStatus(t, rec, http.StatusCreated)
	created := decodeSoundboard(t, rec)

	// Audio serve: requires auth, returns headers and exact bytes.
	if r := h.do(t, http.MethodGet, created.URL, "", nil, ""); r.Code != http.StatusUnauthorized {
		t.Fatalf("anon audio status=%d, want 401", r.Code)
	}
	if r := h.do(t, http.MethodGet, "/api/v1/soundboard/99999/audio", h.memberToken, nil, ""); r.Code != http.StatusNotFound {
		t.Fatalf("missing audio status=%d, want 404", r.Code)
	}
	audioRec := h.do(t, http.MethodGet, created.URL, h.memberToken, nil, "")
	requireStatus(t, audioRec, http.StatusOK)
	if !bytes.Equal(audioRec.Body.Bytes(), clip) {
		t.Errorf("audio bytes mismatch: got %d want %d", audioRec.Body.Len(), len(clip))
	}
	if got := audioRec.Header().Get("Content-Type"); got != "audio/webm" {
		t.Errorf("Content-Type = %q, want audio/webm", got)
	}
	if got := audioRec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Errorf("X-Content-Type-Options = %q", got)
	}
	if got := audioRec.Header().Get("Content-Disposition"); got != "inline" {
		t.Errorf("Content-Disposition = %q", got)
	}
	if got := audioRec.Header().Get("Cache-Control"); got != "private, max-age=86400, immutable" {
		t.Errorf("Cache-Control = %q", got)
	}

	// PATCH gates & partial updates.
	if r := h.patch(t, h.memberToken, created.ID, `{"name":"Hack"}`); r.Code != http.StatusForbidden {
		t.Fatalf("member patch status=%d, want 403", r.Code)
	}
	r := h.patch(t, h.adminToken, created.ID, `{"name":"Snare","emoji":"","volume":50}`)
	requireStatus(t, r, http.StatusOK)
	updated := decodeSoundboard(t, r)
	if updated.Name != "Snare" || updated.Emoji != nil || updated.Volume != 50 {
		t.Errorf("updated = %+v", updated)
	}
	if h.broadcaster.count() != 2 {
		t.Errorf("broadcaster calls = %d, want 2", h.broadcaster.count())
	}

	// DELETE gates & cleanup.
	if r := h.do(t, http.MethodDelete, fmt.Sprintf("/api/v1/soundboard/%d", created.ID), h.memberToken, nil, ""); r.Code != http.StatusForbidden {
		t.Fatalf("member delete status=%d, want 403", r.Code)
	}
	delRec := h.do(t, http.MethodDelete, fmt.Sprintf("/api/v1/soundboard/%d", created.ID), h.adminToken, nil, "")
	if delRec.Code != http.StatusNoContent {
		t.Fatalf("delete status=%d body=%s", delRec.Code, delRec.Body.String())
	}
	if h.storedFiles(t) != 0 {
		t.Errorf("deleted soundboard left file behind")
	}
	if h.broadcaster.count() != 3 || len(h.broadcaster.calls[2]) != 0 {
		t.Errorf("delete broadcast = %+v", h.broadcaster.calls)
	}
}
