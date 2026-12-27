package main

// Dropped-image loading: dragging from the Curio main window or a browser
// gives the page a file:// path or http(s) URL, which the sandboxed page
// cannot read itself. The helper reads/fetches it, downscales to a JPEG
// (long edge 1600, same as upload) and returns base64 — small enough for
// process.run stdout. Nothing is imported into the library.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

const (
	maxDropBytes  = 100 << 20
	dropLongEdge  = 1600
	dropJpegQual  = 85
)

var imageExts = map[string]bool{
	".jpg": true, ".jpeg": true, ".png": true, ".gif": true,
	".webp": true, ".bmp": true, ".avif": true, ".tif": true, ".tiff": true,
}

func emitImage(name string, raw []byte) {
	img, format, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		fail(0, "cannot decode image ("+format+"): use JPG/PNG/GIF")
	}
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	out := img
	if max(w, h) > dropLongEdge {
		scale := float64(dropLongEdge) / float64(max(w, h))
		out = resizeBilinear(img, max(1, int(float64(w)*scale)), max(1, int(float64(h)*scale)))
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, flattenOnWhite(out), &jpeg.Options{Quality: dropJpegQual}); err != nil {
		fail(0, "encode jpeg: "+err.Error())
	}
	reply, _ := json.Marshal(map[string]any{
		"ok": true, "name": name, "width": w, "height": h,
		"imageBase64": base64.StdEncoding.EncodeToString(buf.Bytes()),
	})
	fmt.Println(string(reply))
}

func readDropFile(path string) {
	if !imageExts[strings.ToLower(filepath.Ext(path))] {
		fail(0, "not an image file: "+filepath.Base(path))
	}
	info, err := os.Stat(path)
	if err != nil {
		fail(0, "read file: "+err.Error())
	}
	if info.Size() > maxDropBytes {
		fail(0, "image over 100 MiB")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		fail(0, "read file: "+err.Error())
	}
	emitImage(filepath.Base(path), raw)
}

func fetchDropImage(client *http.Client, rawURL string) {
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		fail(0, "only http(s) image URLs can be dropped")
	}
	resp, err := client.Get(rawURL)
	if err != nil {
		fail(0, networkError(err))
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		fail(resp.StatusCode, fmt.Sprintf("fetch image HTTP %d", resp.StatusCode))
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxDropBytes+1))
	if err != nil {
		fail(0, "read image: "+err.Error())
	}
	if len(raw) > maxDropBytes {
		fail(0, "image over 100 MiB")
	}
	name := filepath.Base(u.Path)
	if name == "" || name == "." || name == "/" {
		name = "dropped-image"
	}
	if unescaped, err := url.PathUnescape(name); err == nil {
		name = unescaped
	}
	emitImage(name, raw)
}

func flattenOnWhite(img image.Image) image.Image {
	b := img.Bounds()
	out := image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	for y := 0; y < b.Dy(); y++ {
		for x := 0; x < b.Dx(); x++ {
			r, g, bl, a := img.At(b.Min.X+x, b.Min.Y+y).RGBA()
			if a == 0xffff {
				out.SetRGBA(x, y, color.RGBA{uint8(r >> 8), uint8(g >> 8), uint8(bl >> 8), 255})
			} else {
				// RGBA() is alpha-premultiplied; composite over white.
				inv := 0xffff - a
				out.SetRGBA(x, y, color.RGBA{
					uint8((r + inv) >> 8), uint8((g + inv) >> 8), uint8((bl + inv) >> 8), 255})
			}
		}
	}
	return out
}

func resizeBilinear(img image.Image, dw, dh int) image.Image {
	b := img.Bounds()
	sw, sh := b.Dx(), b.Dy()
	out := image.NewRGBA(image.Rect(0, 0, dw, dh))
	for y := 0; y < dh; y++ {
		sy := (float64(y)+0.5)*float64(sh)/float64(dh) - 0.5
		y0 := clampInt(int(sy), 0, sh-1)
		y1 := clampInt(y0+1, 0, sh-1)
		fy := clampFloat(sy-float64(y0), 0, 1)
		for x := 0; x < dw; x++ {
			sx := (float64(x)+0.5)*float64(sw)/float64(dw) - 0.5
			x0 := clampInt(int(sx), 0, sw-1)
			x1 := clampInt(x0+1, 0, sw-1)
			fx := clampFloat(sx-float64(x0), 0, 1)
			var acc [3]float64
			for _, p := range []struct {
				x, y int
				w    float64
			}{{x0, y0, (1 - fx) * (1 - fy)}, {x1, y0, fx * (1 - fy)},
				{x0, y1, (1 - fx) * fy}, {x1, y1, fx * fy}} {
				r, g, bl, _ := img.At(b.Min.X+p.x, b.Min.Y+p.y).RGBA()
				acc[0] += float64(r>>8) * p.w
				acc[1] += float64(g>>8) * p.w
				acc[2] += float64(bl>>8) * p.w
			}
			out.SetRGBA(x, y, color.RGBA{uint8(acc[0]), uint8(acc[1]), uint8(acc[2]), 255})
		}
	}
	return out
}

func clampInt(v, lo, hi int) int { return min(max(v, lo), hi) }
func clampFloat(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

