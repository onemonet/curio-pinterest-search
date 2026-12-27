//go:build windows

package main

import (
	"os/exec"
	"strings"
	"syscall"
)

// systemProxy reads the per-user Windows system proxy (the one browsers and
// Electron apps use) from the registry via reg.exe, stdlib only. Returns the
// raw ProxyServer value, or "" when disabled/unreadable.
func systemProxy() string {
	const key = `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`
	if !regDwordIsOne(key, "ProxyEnable") {
		return ""
	}
	return regString(key, "ProxyServer")
}

func regQuery(key, name string) string {
	cmd := exec.Command("reg", "query", key, "/v", name)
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
