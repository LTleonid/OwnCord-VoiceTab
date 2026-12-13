package api

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"math"
	"mime/multipart"
	"net/http"
	"strconv"
	"strings"

	"github.com/J3vb/OwnCord/Server/httperr"
	"github.com/J3vb/OwnCord/Server/service"
)

const (
	soundboardMimeRefusal = "soundboard clip must be an MP3, OGG, WAV or WebM audio file"
	soundboardSniffBytes  = 512
	maxWAVChunks          = 1024
)

type parsedSoundboardUpload struct {
	name       string
	rawEmoji   string
	volume     int64
	durationMs int64
	mimeType   string
	size       int64
	file       multipart.File
}

// parseSoundboardCreateRequest bounds, parses, and validates the multipart
// soundboard upload without writing to storage or the database. On ok=true the
// caller owns closing parsed.file and removing r.MultipartForm temp files.
func parseSoundboardCreateRequest(w http.ResponseWriter, r *http.Request, maxBodyBytes int64) (parsedSoundboardUpload, bool) {
	release := transferBody(w, r, maxBodyBytes)
	defer release()

	if err := r.ParseMultipartForm(soundboardMultipartMemoryLimit); err != nil {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
		if writeTransferTimedOut(w, err, "soundboard upload") {
			return parsedSoundboardUpload{}, false
		}
		if _, maxErr := errors.AsType[*http.MaxBytesError](err); maxErr {
			writeErr(w, http.StatusRequestEntityTooLarge, httperr.CodePayloadTooLarge, "request body exceeds the upload size limit")
			return parsedSoundboardUpload{}, false
		}
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "invalid multipart form")
		return parsedSoundboardUpload{}, false
	}
	cleanupForm := func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}

	name, err := service.ValidateSoundboardName(r.FormValue("name"))
	if err != nil {
		cleanupForm()
		writeServiceError(r.Context(), w, err)
		return parsedSoundboardUpload{}, false
	}
	rawEmoji := r.FormValue("emoji")
	if _, err := service.ValidateStickerEmoji(rawEmoji); err != nil {
		cleanupForm()
		writeServiceError(r.Context(), w, err)
		return parsedSoundboardUpload{}, false
	}
	volume, volOK := parseOptionalSoundboardVolume(r.Context(), w, r.FormValue("volume"))
	if !volOK {
		cleanupForm()
		return parsedSoundboardUpload{}, false
	}
	durationMs, durOK := parseOptionalSoundboardDurationMs(r.Context(), w, r.FormValue("duration_ms"))
	if !durOK {
		cleanupForm()
		return parsedSoundboardUpload{}, false
	}

	file, _, err := r.FormFile("file")
	if err != nil {
		cleanupForm()
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "missing file field")
		return parsedSoundboardUpload{}, false
	}

	size, seekErr := file.Seek(0, io.SeekEnd)
	if seekErr != nil {
		_ = file.Close()
		cleanupForm()
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "failed to read uploaded file")
		return parsedSoundboardUpload{}, false
	}
	if _, seekErr := file.Seek(0, io.SeekStart); seekErr != nil {
		_ = file.Close()
		cleanupForm()
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "failed to read uploaded file")
		return parsedSoundboardUpload{}, false
	}
	if size <= 0 {
		_ = file.Close()
		cleanupForm()
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, soundboardMimeRefusal)
		return parsedSoundboardUpload{}, false
	}

	headLen := int(min(size, soundboardSniffBytes))
	head := make([]byte, headLen)
	if _, err := io.ReadFull(file, head); err != nil {
		_ = file.Close()
		cleanupForm()
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "failed to read uploaded file")
		return parsedSoundboardUpload{}, false
	}
	mimeType := sniffSoundboardAudio(head)
	if mimeType == "" {
		_ = file.Close()
		cleanupForm()
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, soundboardMimeRefusal)
		return parsedSoundboardUpload{}, false
	}

	if mimeType == "audio/wav" {
		if wavMs, valid := parseWAVDurationMs(file, size); valid {
			if _, err := service.ValidateSoundboardDurationMs(wavMs); err != nil {
				_ = file.Close()
				cleanupForm()
				writeServiceError(r.Context(), w, err)
				return parsedSoundboardUpload{}, false
			}
			if wavMs > 0 {
				durationMs = wavMs
			}
		}
	}

	if _, err := file.Seek(0, io.SeekStart); err != nil {
		_ = file.Close()
		cleanupForm()
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "failed to read uploaded file")
		return parsedSoundboardUpload{}, false
	}

	return parsedSoundboardUpload{
		name:       name,
		rawEmoji:   rawEmoji,
		volume:     volume,
		durationMs: durationMs,
		mimeType:   mimeType,
		size:       size,
		file:       file,
	}, true
}

func parseOptionalSoundboardVolume(ctx context.Context, w http.ResponseWriter, raw string) (int64, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return service.DefaultSoundboardVolume, true
	}
	v, err := strconv.ParseInt(trimmed, 10, 64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "soundboard volume must be an integer between 10 and 100")
		return 0, false
	}
	if _, err := service.ValidateSoundboardVolume(v); err != nil {
		writeServiceError(ctx, w, err)
		return 0, false
	}
	return v, true
}

func parseOptionalSoundboardDurationMs(ctx context.Context, w http.ResponseWriter, raw string) (int64, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return 0, true
	}
	d, err := strconv.ParseInt(trimmed, 10, 64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, "soundboard duration_ms must be a non-negative integer")
		return 0, false
	}
	if _, err := service.ValidateSoundboardDurationMs(d); err != nil {
		writeServiceError(ctx, w, err)
		return 0, false
	}
	return d, true
}

// sniffSoundboardAudio identifies MP3, OGG, WAV or WebM from magic bytes, or "".
func sniffSoundboardAudio(head []byte) string {
	switch {
	case len(head) >= 12 && string(head[0:4]) == "RIFF" && string(head[8:12]) == "WAVE":
		return "audio/wav"
	case len(head) >= 4 && string(head[0:4]) == "OggS":
		return "audio/ogg"
	case len(head) >= 4 && head[0] == 0x1A && head[1] == 0x45 && head[2] == 0xDF && head[3] == 0xA3 &&
		bytes.Contains(head[:min(len(head), soundboardSniffBytes)], []byte("webm")):
		return "audio/webm"
	case len(head) >= 3 && string(head[0:3]) == "ID3":
		return "audio/mpeg"
	case len(head) >= 3 && head[0] == 0xFF && (head[1]&0xE0) == 0xE0 &&
		((head[1]>>1)&0x03) != 0 && ((head[2]>>4)&0x0F) != 0x0F && ((head[2]>>2)&0x03) != 0x03:
		return "audio/mpeg"
	default:
		return ""
	}
}

// parseWAVDurationMs walks RIFF chunks to compute duration_ms from fmt byteRate
// and data chunk size when both are present and valid.
func parseWAVDurationMs(r io.ReadSeeker, fileSize int64) (int64, bool) {
	if fileSize < 12 {
		return 0, false
	}
	if _, err := r.Seek(12, io.SeekStart); err != nil {
		return 0, false
	}
	offset := int64(12)
	var (
		byteRate uint32
		dataSize uint64
		sawFmt   bool
		sawData  bool
	)
	var hdr [8]byte
	var fmtBuf [16]byte
	for range maxWAVChunks {
		if offset < 12 || offset+8 > fileSize {
			break
		}
		if _, err := io.ReadFull(r, hdr[:]); err != nil {
			break
		}
		chunkID := string(hdr[0:4])
		chunkSize := binary.LittleEndian.Uint32(hdr[4:8])
		dataStart := offset + 8
		padded := int64(chunkSize) + int64(chunkSize&1)
		nextOffset := dataStart + padded

		if chunkID == "fmt " && chunkSize >= 16 && dataStart+16 <= fileSize {
			if _, err := io.ReadFull(r, fmtBuf[:]); err != nil {
				break
			}
			byteRate = binary.LittleEndian.Uint32(fmtBuf[8:12])
			sawFmt = true
		} else if chunkID == "data" {
			dataSize = uint64(chunkSize)
			sawData = true
		}

		if sawFmt && sawData {
			break
		}
		if nextOffset <= offset || nextOffset > fileSize {
			break
		}
		if _, err := r.Seek(nextOffset, io.SeekStart); err != nil {
			break
		}
		offset = nextOffset
	}
	if !sawFmt || !sawData || byteRate == 0 {
		return 0, false
	}
	ms := (dataSize * 1000) / uint64(byteRate)
	if ms > math.MaxInt64 {
		return math.MaxInt64, true
	}
	return int64(ms), true
}
