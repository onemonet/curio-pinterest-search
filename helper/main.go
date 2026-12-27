// Pinterest visual-search upload helper for the Curio plugin.
//
// Why this exists: Pinterest's visual-search endpoint returns no
// Access-Control-Allow-Origin header, so a sandboxed Curio plugin page
// cannot read the response of a cross-origin upload (CORS), and Curio's
// net.request only supports GET. This small program runs through Curio's
// process.run (exec permission) and does the multipart PUT natively.
//
// Protocol: stdin one JSON object
//   {"imageBase64":"...","bookmark":"..."}        search
//   {"probe":["https://i.pinimg.com/...", ...]}   originals probing (HEAD)
//   {"readFile":"E:\\photos\\a.jpg"}               dropped file:// path
//   {"fetchImage":"https://.../a.jpg"}             dropped image URL
// Optional "proxy":"http://127.0.0.1:7890" (plugin settings) overrides the
// env vars and the Windows system proxy; "direct" forces no proxy.
// stdout one JSON object:
//   search: {"ok":true,"status":200,"body":{trimmed pinterest json}} — only
//   the fields the page engine uses; the raw body (~174 pins) is large
//   enough that Curio process.run stdout truncation broke JSON.parse.
//   probe:  {"ok":true,"results":[{"url":"...","status":200,"finalUrl":"..."}]}
//   error:  {"ok":false,"error":"...","status":401}
package main

import (
	"bytes"
	"net"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

const endpoint = "https://api.pinterest.com/v3/visual_search/extension/image/"

type request struct {
	ImageBase64 string   `json:"imageBase64"`
	Bookmark    string   `json:"bookmark"`
	Probe       []string `json:"probe"`
	ReadFile    string   `json:"readFile"`
	FetchImage  string   `json:"fetchImage"`
	Proxy       string   `json:"proxy"`
}

// proxyHint describes the proxy in use for network error messages.
var proxyHint = "direct"

func networkError(err error) string {
	return "request failed: " + err.Error() +
		" (proxy: " + proxyHint + "; if Pinterest is unreachable directly, " +
		"enable your system proxy or set a proxy in the plugin settings)"
}

func fail(status int, msg string) {
	out, _ := json.Marshal(map[string]any{"ok": false, "status": status, "error": msg})
	fmt.Println(string(out))
	os.Exit(0)
}

func main() {
	raw, err := io.ReadAll(os.Stdin)
	if err != nil {
		fail(0, "read stdin: "+err.Error())
	}
	var req request
	if err := json.Unmarshal(raw, &req); err != nil {
		fail(0, "invalid request JSON: "+err.Error())
	}
	proxyURL, source, err := resolveProxy(req.Proxy)
	if err != nil {
		fail(0, err.Error())
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	// Short, staged network deadlines: a dead proxy or unreachable
	// Pinterest must fail in seconds (Eagle searches in seconds via the
	// system proxy), never hang the plugin UI.
	transport.DialContext = (&net.Dialer{Timeout: 8 * time.Second}).DialContext
	transport.TLSHandshakeTimeout = 8 * time.Second
	transport.ResponseHeaderTimeout = 15 * time.Second
	transport.ExpectContinueTimeout = 2 * time.Second
	if proxyURL != nil {
		transport.Proxy = http.ProxyURL(proxyURL)
		proxyHint = proxyURL.Redacted() + " (" + source + ")"
	} else {
		transport.Proxy = nil
		proxyHint = source
	}
	client := &http.Client{Timeout: 25 * time.Second, Transport: transport}
	fmt.Fprintln(os.Stderr, "proxy: "+proxyHint)
	if req.ReadFile != "" {
		readDropFile(req.ReadFile)
		return
	}
	if req.FetchImage != "" {
		fetchDropImage(client, req.FetchImage)
		return
	}
	if len(req.Probe) > 0 {
		probe(client, req.Probe)
		return
	}
	search(client, req)
}

func search(client *http.Client, req request) {
	img, err := base64.StdEncoding.DecodeString(req.ImageBase64)
	if err != nil || len(img) == 0 {
		fail(0, "imageBase64 missing or invalid")
	}
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	part, err := w.CreateFormFile("image", "search.jpg")
	if err != nil {
		fail(0, err.Error())
	}
	if _, err := part.Write(img); err != nil {
		fail(0, err.Error())
	}
	for _, kv := range [][2]string{{"x", "0"}, {"y", "0"}, {"w", "1"}, {"h", "1"}, {"page_size", "100"}} {
		_ = w.WriteField(kv[0], kv[1])
	}
	if err := w.Close(); err != nil {
		fail(0, err.Error())
	}
	u := endpoint
	if req.Bookmark != "" {
		u += "?bookmark=" + url.QueryEscape(req.Bookmark)
	}
	httpReq, err := http.NewRequest(http.MethodPut, u, &buf)
	if err != nil {
		fail(0, err.Error())
	}
	httpReq.Header.Set("Content-Type", w.FormDataContentType())
	fmt.Fprintln(os.Stderr, "connecting api.pinterest.com")
	resp, err := client.Do(httpReq)
	if err != nil {
		fail(0, networkError(err))
	}
	fmt.Fprintf(os.Stderr, "status %d\n", resp.StatusCode)
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if err != nil {
		fail(resp.StatusCode, "read response: "+err.Error())
	}
	if resp.StatusCode != http.StatusOK {
		fail(resp.StatusCode, fmt.Sprintf("Pinterest HTTP %d", resp.StatusCode))
	}
	trimmed, err := trimSearchBody(body)
	if err != nil {
		fail(resp.StatusCode, "Pinterest returned non-JSON response")
	}
	out, _ := json.Marshal(map[string]any{"ok": true, "status": resp.StatusCode, "body": trimmed})
	fmt.Println(string(out))
}


// pinFields are the only per-pin fields src/lib/engine.ts reads. Returning
// the raw Pinterest body made stdout huge and Curio's process.run wait-mode
// stdout appears capped, truncating the JSON. Trimming cuts >80%.
var pinFields = []string{
	"id", "pin_id", "title", "link", "pin_url",
	"image_medium_url", "image_large_url", "image_square_url",
	"image_medium_size_pixels", "image_large_size_pixels",
}

func trimSearchBody(body []byte) (any, error) {
	var raw map[string]any
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, err
	}
	out := map[string]any{}
	for _, k := range []string{"status", "bookmark"} {
		if v, ok := raw[k]; ok {
			out[k] = v
		}
	}
	data, _ := raw["data"].([]any)
	pins := make([]any, 0, len(data))
	for _, item := range data {
		pin, ok := item.(map[string]any)
		if !ok {
			continue
		}
		trimmed := map[string]any{}
		for _, k := range pinFields {
			if v, ok := pin[k]; ok && v != nil && v != "" {
				trimmed[k] = v
			}
		}
		pins = append(pins, trimmed)
	}
	out["data"] = pins
	return out, nil
}

func probe(client *http.Client, urls []string) {
	type result struct {
		URL      string `json:"url"`
		Status   int    `json:"status"`
		FinalURL string `json:"finalUrl"`
	}
	results := []result{}
	for _, raw := range urls {
		u, err := url.Parse(raw)
		host := ""
		if err == nil {
			host = strings.ToLower(u.Hostname())
		}
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") ||
			!(host == "pinimg.com" || strings.HasSuffix(host, ".pinimg.com") ||
				host == "pinterest.com" || strings.HasSuffix(host, ".pinterest.com")) {
			results = append(results, result{URL: raw, Status: 0})
			continue
		}
		req, err := http.NewRequest(http.MethodHead, raw, nil)
		if err != nil {
			results = append(results, result{URL: raw, Status: 0})
			continue
		}
		resp, err := client.Do(req)
		if err != nil {
			results = append(results, result{URL: raw, Status: 0})
			continue
		}
		resp.Body.Close()
		results = append(results, result{URL: raw, Status: resp.StatusCode, FinalURL: resp.Request.URL.String()})
	}
	out, _ := json.Marshal(map[string]any{"ok": true, "results": results})
	fmt.Println(string(out))
}
