package api

import (
	"bytes"
	"encoding/binary"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/J3vb/OwnCord/Server/service"
)

func buildFuzzSoundboardMultipart(name, emoji, volume, duration string, fileData []byte) (string, []byte) {
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	if name != "" {
		_ = w.WriteField("name", name)
	}
	if emoji != "" {
		_ = w.WriteField("emoji", emoji)
	}
	if volume != "" {
		_ = w.WriteField("volume", volume)
	}
	if duration != "" {
		_ = w.WriteField("duration_ms", duration)
	}
	if fileData != nil {
		part, _ := w.CreateFormFile("file", "clip.wav")
		_, _ = part.Write(fileData)
	}
	_ = w.Close()
	return w.FormDataContentType(), body.Bytes()
}

func fuzzWAV(byteRate uint32, data []byte) []byte {
	total := 12 + 8 + 16 + 8 + len(data)
	buf := make([]byte, total)
	copy(buf[0:4], "RIFF")
	binary.LittleEndian.PutUint32(buf[4:8], uint32(total-8))
	copy(buf[8:12], "WAVE")
	copy(buf[12:16], "fmt ")
	binary.LittleEndian.PutUint32(buf[16:20], 16)
	binary.LittleEndian.PutUint32(buf[28:32], byteRate)
	copy(buf[36:40], "data")
	binary.LittleEndian.PutUint32(buf[40:44], uint32(len(data)))
	copy(buf[44:], data)
	return buf
}

func FuzzCreateSoundboard(f *testing.F) {
	ct1, b1 := buildFuzzSoundboardMultipart("Airhorn", "📣", "90", "1500", []byte("OggS\x00\x02hello"))
	f.Add(ct1, b1)
	ct2, b2 := buildFuzzSoundboardMultipart("Bell", "", "", "", fuzzWAV(8000, make([]byte, 8000)))
	f.Add(ct2, b2)
	ct3, b3 := buildFuzzSoundboardMultipart("Bad", "", "999", "", []byte("nope"))
	f.Add(ct3, b3)
	f.Add("multipart/form-data; boundary=x", []byte("--x--\r\n"))

	f.Fuzz(func(t *testing.T, contentType string, body []byte) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/soundboard/", bytes.NewReader(body))
		if contentType != "" {
			req.Header.Set("Content-Type", contentType)
		}
		rec := httptest.NewRecorder()
		parsed, ok := parseSoundboardCreateRequest(rec, req, uploadBodyCap(2<<20))
		if !ok {
			return
		}
		defer func() {
			_ = parsed.file.Close()
			if req.MultipartForm != nil {
				_ = req.MultipartForm.RemoveAll()
			}
		}()
		if parsed.size <= 0 {
			t.Fatalf("accepted non-positive size %d", parsed.size)
		}
		if _, err := service.ValidateSoundboardName(parsed.name); err != nil {
			t.Fatalf("accepted invalid name %q: %v", parsed.name, err)
		}
		if _, err := service.ValidateSoundboardVolume(parsed.volume); err != nil {
			t.Fatalf("accepted invalid volume %d: %v", parsed.volume, err)
		}
		if _, err := service.ValidateSoundboardDurationMs(parsed.durationMs); err != nil {
			t.Fatalf("accepted invalid duration %d: %v", parsed.durationMs, err)
		}
		switch parsed.mimeType {
		case "audio/wav", "audio/ogg", "audio/webm", "audio/mpeg":
		default:
			t.Fatalf("accepted unexpected mime %q", parsed.mimeType)
		}
	})
}

func FuzzSniffSoundboardAudio(f *testing.F) {
	f.Add(fuzzWAV(8000, make([]byte, 4000)))
	f.Add([]byte("OggS\x00\x02"))
	f.Add([]byte{0x1A, 0x45, 0xDF, 0xA3, 0x42, 0x82, 0x84, 'w', 'e', 'b', 'm'})
	f.Add([]byte("ID3\x03\x00\x00"))
	f.Add([]byte{0xFF, 0xFB, 0x90, 0x00})
	f.Add([]byte("RIFF\x00\x00\x00\x00WAVEfmt \xff\xff\xff\xff"))
	f.Add([]byte{})

	f.Fuzz(func(t *testing.T, data []byte) {
		mime := sniffSoundboardAudio(data)
		switch mime {
		case "", "audio/wav", "audio/ogg", "audio/webm", "audio/mpeg":
		default:
			t.Fatalf("unexpected mime %q", mime)
		}
		if ms, ok := parseWAVDurationMs(bytes.NewReader(data), int64(len(data))); ok && ms < 0 {
			t.Fatalf("negative WAV duration %d", ms)
		}
	})
}
