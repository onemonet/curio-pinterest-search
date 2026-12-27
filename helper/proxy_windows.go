//go:build windows

package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

// systemProxy reads the per-user Windows system proxy (the one browsers and
// Electron apps use) from the registry via reg.exe, stdlib only. Returns the
// raw ProxyServer value, or "" when disabled/unreadable.
func systemProxy() string {
	const key = `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`
	// Diagnostics to stderr (page shows the last line): PAC/WPAD setups
	// have no ProxyServer, which silently meant "direct" before.
	if pac := regString(key, "AutoConfigURL"); pac != "" {
		fmt.Fprintln(os.Stderr, "system proxy: PAC AutoConfigURL set (unsupported, set proxy in plugin settings)")
	}
	if !regDwordIsOne(key, "ProxyEnable") {
		fmt.Fprintln(os.Stderr, "system proxy: disabled")
		return ""
	}
	v := regString(key, "ProxyServer")
	fmt.Fprintln(os.Stderr, "system proxy: ProxyServer="+v)
	return v
}

func regQuery(key, name string) string {
	// reg.exe must never hang the search; 3s is generous for a registry read.
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "reg", "query", key, "/v", name)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	out, err := cmd.Output()
	if err != nil {
		return ""
	}
	// Lines look like: "    ProxyServer    REG_SZ    127.0.0.1:7890"
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 3 && strings.EqualFold(fields[0], name) {
			return strings.Join(fields[2:], " ")
		}
	}
	return ""
}

func regDwordIsOne(key, name string) bool {
	v := regQuery(key, name) // e.g. "0x1"
	return v == "0x1" || v == "1"
}

func regString(key, name string) string {
	return strings.TrimSpace(regQuery(key, name))
}
