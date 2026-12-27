package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func captureStdout(t *testing.T, fn func()) map[string]any {
	t.Helper()
	old := os.Stdout
	r, w, _ := os.Pipe()
	os.Stdout = w
	fn()
	w.Close()
	os.Stdout = old
	raw, _ := io.ReadAll(r)
	var out map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(raw), &out); err != nil {
		t.Fatalf("stdout not JSON: %v (%s)", err, raw)
	}
	return out
}

func TestReadDropFileDownscales(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 3200, 1600))
	for y := 0; y < 1600; y++ {
		for x := 0; x < 3200; x++ {
			img.Set(x, y, color.RGBA{200, 80, 40, 255})
		}
	}
	path := filepath.Join(t.TempDir(), "big.png")
	f, _ := os.Create(path)
	png.Encode(f, img)
	f.Close()

	out := captureStdout(t, func() { readDropFile(path) })
	if out["ok"] != true || out["name"] != "big.png" {
		t.Fatalf("bad reply: %v", out)
	}
	if out["width"].(float64) != 3200 || out["height"].(float64) != 1600 {
		t.Fatalf("original dims lost: %v", out)
	}
	jpegBytes, err := base64.StdEncoding.DecodeString(out["imageBase64"].(string))
	if err != nil {
		t.Fatal(err)
	}
	decoded, format, err := image.Decode(bytes.NewReader(jpegBytes))
	if err != nil || format != "jpeg" {
		t.Fatalf("not jpeg: %v %s", err, format)
	}
	if decoded.Bounds().Dx() != 1600 || decoded.Bounds().Dy() != 800 {
		t.Fatalf("not downscaled: %v", decoded.Bounds())
	}
	if len(out["imageBase64"].(string)) > 1<<20 {
		t.Fatal("base64 exceeds process.run stdout budget")
	}
}
