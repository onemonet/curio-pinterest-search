package main

import "testing"

func TestParseProxyServer(t *testing.T) {
	cases := []struct{ in, want string }{
		{"", ""},
		{"127.0.0.1:7890", "127.0.0.1:7890"},
		{" http://127.0.0.1:7890 ", "http://127.0.0.1:7890"},
		{"http=127.0.0.1:7890;https=127.0.0.1:7891", "127.0.0.1:7891"},
		{"https=127.0.0.1:7891;http=127.0.0.1:7890", "127.0.0.1:7891"},
		{"http=127.0.0.1:7890;ftp=127.0.0.1:21", "127.0.0.1:7890"},
		{"ftp=127.0.0.1:21", ""},
		{"socks=127.0.0.1:1080", "socks5://127.0.0.1:1080"},
		{"http=127.0.0.1:7890;socks=127.0.0.1:1080", "127.0.0.1:7890"},
		{"HTTP = 127.0.0.1:7890 ; HTTPS = 127.0.0.1:7891", "127.0.0.1:7891"},
	}
	for _, c := range cases {
		if got := parseProxyServer(c.in); got != c.want {
			t.Errorf("parseProxyServer(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestNormalizeProxy(t *testing.T) {
	ok := []struct{ in, want string }{
		{"", ""},
		{"direct", ""},
		{"127.0.0.1:7890", "http://127.0.0.1:7890"},
		{"http://127.0.0.1:7890", "http://127.0.0.1:7890"},
		{"https://user:pass@proxy.example:8443", "https://user:pass@proxy.example:8443"},
	}
	for _, c := range ok {
		u, err := normalizeProxy(c.in)
		if err != nil {
			t.Errorf("normalizeProxy(%q) error: %v", c.in, err)
			continue
		}
		got := ""
		if u != nil {
			got = u.String()
		}
		if got != c.want {
			t.Errorf("normalizeProxy(%q) = %q, want %q", c.in, got, c.want)
		}
	}
	for _, in := range []string{"socks5://127.0.0.1:1080", "socks://127.0.0.1:1080", "ftp://127.0.0.1:21", "http://"} {
		if _, err := normalizeProxy(in); err == nil {
			t.Errorf("normalizeProxy(%q) should error", in)
		}
	}
}

func TestResolveProxyExplicit(t *testing.T) {
	u, src, err := resolveProxy("127.0.0.1:7890")
	if err != nil || u == nil || u.String() != "http://127.0.0.1:7890" || src != "plugin settings" {
		t.Errorf("explicit: u=%v src=%q err=%v", u, src, err)
	}
	u, _, err = resolveProxy("direct")
	if err != nil || u != nil {
		t.Errorf("direct: u=%v err=%v", u, err)
	}
	if _, _, err = resolveProxy("socks5://127.0.0.1:1080"); err == nil {
		t.Error("socks5 explicit should error")
	}
}

func TestResolveProxyEnv(t *testing.T) {
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:9999")
	u, src, err := resolveProxy("")
	if err != nil || u == nil || u.Port() != "9999" || src != "environment" {
		t.Errorf("env: u=%v src=%q err=%v", u, src, err)
	}
	// Explicit setting wins over env.
	u, src, err = resolveProxy("127.0.0.1:7890")
	if err != nil || u == nil || u.Port() != "7890" || src != "plugin settings" {
		t.Errorf("explicit over env: u=%v src=%q err=%v", u, src, err)
	}
}
