package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestTrimSearchBody(t *testing.T) {
	raw := `{"status":"success","bookmark":"NEXT","annotations":[],"url":"https://s3.example/x","data":[
		{"id":123,"title":"A","link":"https://example.com/a","pin_url":"https://www.pinterest.com/pin/123/",
		 "image_medium_url":"https://i.pinimg.com/736x/a.jpg","image_large_url":"https://i.pinimg.com/originals/a.jpg",
		 "image_square_url":"https://i.pinimg.com/236x/a.jpg","image_medium_size_pixels":{"width":736,"height":1000},
		 "description":"` + strings.Repeat("x", 5000) + `","pinner":{"username":"someone"},"rich_metadata":{"a":1}},
		{"id":456,"image_medium_url":"https://i.pinimg.com/736x/b.jpg","title":""}
	]}`
	trimmed, err := trimSearchBody([]byte(raw))
	if err != nil {
		t.Fatal(err)
	}
	out, _ := json.Marshal(trimmed)
	if len(out) > len(raw)/4 {
		t.Fatalf("trimmed %d bytes, raw %d, want >75%% cut", len(out), len(raw))
	}
	var m map[string]any
	if err := json.Unmarshal(out, &m); err != nil {
		t.Fatal(err)
	}
	if m["status"] != "success" || m["bookmark"] != "NEXT" {
		t.Fatalf("status/bookmark lost: %v", m)
	}
	if _, ok := m["annotations"]; ok {
		t.Fatal("annotations should be dropped")
	}
	pins := m["data"].([]any)
	pin := pins[0].(map[string]any)
	for _, k := range []string{"id", "title", "link", "image_medium_url", "image_medium_size_pixels"} {
		if _, ok := pin[k]; !ok {
			t.Fatalf("field %s lost", k)
		}
	}
	for _, k := range []string{"description", "pinner", "rich_metadata"} {
		if _, ok := pin[k]; ok {
			t.Fatalf("field %s should be dropped", k)
		}
	}
	if _, ok := pins[1].(map[string]any)["title"]; ok {
		t.Fatal("empty title should be dropped")
	}
	if _, err := trimSearchBody([]byte("not json")); err == nil {
		t.Fatal("invalid JSON should error")
	}
}
