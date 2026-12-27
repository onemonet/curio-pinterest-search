//go:build !windows

package main

// No system-proxy lookup outside Windows; env vars / plugin settings apply.
func systemProxy() string { return "" }
