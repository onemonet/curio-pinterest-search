package main

import (
	"fmt"
	"net/url"
	"os"
	"strings"
)

// Proxy resolution order: explicit `proxy` in the request JSON (plugin
// settings), then HTTPS_PROXY/https_proxy/ALL_PROXY/all_proxy/HTTP_PROXY/
// http_proxy env vars, then the Windows system proxy (registry; see
// proxy_windows.go). Electron apps (Eagle/Pixcall) inherit the system proxy
// automatically; a Go program does not, which is why this exists.
// The special value "direct" forces no proxy.

// normalizeProxy parses one proxy value: "127.0.0.1:7890",
// "http://127.0.0.1:7890", optionally with userinfo. Returns nil, nil for
// empty/"direct". SOCKS is rejected: Go stdlib has no SOCKS5 dialer
// (golang.org/x/net/proxy is not stdlib), so ask for the HTTP proxy port
// that most local proxy tools also expose.
func normalizeProxy(raw string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || strings.EqualFold(raw, "direct") || strings.EqualFold(raw, "none") {
		return nil, nil
	}
	if !strings.Contains(raw, "://") {
		raw = "http://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil {
		return nil, fmt.Errorf("invalid proxy %q: %v", raw, err)
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https":
	case "socks5", "socks5h", "socks":
		return nil, fmt.Errorf("socks5 proxy is not supported; use the HTTP proxy port of your proxy tool instead (e.g. http://127.0.0.1:7890)")
	default:
		return nil, fmt.Errorf("unsupported proxy scheme %q; use an http:// proxy", u.Scheme)
	}
	if u.Host == "" {
		return nil, fmt.Errorf("invalid proxy %q: missing host", raw)
	}
	return u, nil
}

// parseProxyServer parses the Windows Internet Settings ProxyServer value:
// either a single "host:port" for all protocols, or per-protocol entries
// "http=host:port;https=host:port;ftp=...;socks=host:port". Values may carry
// a scheme. Prefers https, then http, then a bare entry; a socks-only entry
// is returned as-is so normalizeProxy can produce the clear socks5 error.
func parseProxyServer(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return ""
	}
	if !strings.Contains(value, "=") {
		return value
	}
	entries := map[string]string{}
	for _, part := range strings.Split(value, ";") {
		k, v, ok := strings.Cut(part, "=")
		if !ok {
			continue
		}
		entries[strings.ToLower(strings.TrimSpace(k))] = strings.TrimSpace(v)
	}
	for _, key := range []string{"https", "http"} {
		if v := entries[key]; v != "" {
			return v
		}
	}
	if v := entries["socks"]; v != "" {
		if strings.Contains(v, "://") {
			return v
		}
		return "socks5://" + v
	}
	return ""
}

func envProxy() string {
	for _, key := range []string{
		"HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy",
	} {
		if v := strings.TrimSpace(os.Getenv(key)); v != "" {
			return v
		}
	}
	return ""
}

// resolveProxy returns the proxy URL to use (nil = direct) and a short
// description of where it came from, for error messages.
func resolveProxy(explicit string) (*url.URL, string, error) {
	if strings.TrimSpace(explicit) != "" {
		u, err := normalizeProxy(explicit)
		if err != nil {
			return nil, "", err
		}
		if u == nil {
			return nil, "direct (plugin settings)", nil
		}
		return u, "plugin settings", nil
	}
	if v := envProxy(); v != "" {
		u, err := normalizeProxy(v)
		if err != nil {
			return nil, "", err
		}
		if u != nil {
			return u, "environment", nil
		}
	}
	if v := systemProxy(); v != "" {
		u, err := normalizeProxy(parseProxyServer(v))
		if err != nil {
			return nil, "", err
		}
		if u != nil {
			return u, "Windows system proxy", nil
		}
	}
	return nil, "direct", nil
}
