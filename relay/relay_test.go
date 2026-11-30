package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

const testToken = "test-token-0123456789abcdef"

func testRelay(t *testing.T, upstream *httptest.Server, tweak func(*config)) (*relay, *httptest.Server) {
	t.Helper()
	cfg := config{
		AppToken: testToken, AdminKey: "admin-key-0123456789", DataDir: t.TempDir(),
		MaxBody: 1 << 20, BodyBudget: 8 << 20, GlobalStreams: 50, IPStreams: 4, DeviceStreams: 3,
		IPPerMinute: 600, DevicePerMinute: 600, IPBurst: 100, DeviceBurst: 100,
		BadTokenLimit: 5, BanFor: time.Hour, RequestLimit: time.Minute, UpstreamSilence: 5 * time.Second,
		UpstreamOverride: upstream.URL,
	}
	if tweak != nil {
		tweak(&cfg)
	}
	r, err := newRelay(cfg)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(r.routes())
	t.Cleanup(srv.Close)
	return r, srv
}

func call(t *testing.T, srv *httptest.Server, method, path string, body string, headers map[string]string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
	req.Header.Set("X-Tarn-Token", testToken)
	req.Header.Set("X-Tarn-Device", "device-aaaa-bbbb")
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		if v == "" {
			req.Header.Del(k)
		} else {
			req.Header.Set(k, v)
		}
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func sseUpstream(t *testing.T, seen *http.Header) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if seen != nil {
			*seen = r.Header.Clone()
		}
		if !strings.HasSuffix(r.URL.Path, "/anthropic/messages") {
			w.WriteHeader(404)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Set-Cookie", "x=1")
		fl := w.(http.Flusher)
		fmt.Fprint(w, "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":12,\"cache_read_input_tokens\":3}}}\n\n")
		fl.Flush()
		fmt.Fprint(w, "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"Привет\"}}\n\n")
		fl.Flush()
		fmt.Fprint(w, "data: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":7}}\n\n")
	}))
}

func TestStreamsAndCountsTokens(t *testing.T) {
	var seen http.Header
	up := sseUpstream(t, &seen)
	defer up.Close()
	r, srv := testRelay(t, up, nil)
	resp := call(t, srv, "POST", "/v1/p/anthropic/messages", `{"model":"claude-haiku-5-5","stream":true}`, map[string]string{"X-Api-Key": "sk-ant-secret", "Anthropic-Version": "2026-10-21", "Cookie": "a=b", "X-Tarn-Version": "0.1.0"})
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(string(body), "Привет") {
		t.Fatalf("status %d body %s", resp.StatusCode, body)
	}
	if resp.Header.Get("Set-Cookie") != "" {
		t.Fatal("cookie leaked")
	}
	if seen.Get("X-Api-Key") != "sk-ant-secret" || seen.Get("Anthropic-Version") != "2026-10-21" {
		t.Fatal("auth headers not forwarded")
	}
	if seen.Get("Cookie") != "" || seen.Get("X-Tarn-Token") != "" || seen.Get("X-Tarn-Device") != "" {
		t.Fatal("private headers forwarded upstream")
	}
	rep := r.stats.report()
	if rep.Today.Requests != 1 || rep.Today.In != 15 || rep.Today.Out != 7 {
		t.Fatalf("bad stats %+v", rep.Today)
	}
	if rep.Recent[0].Model != "claude-haiku-5-5" || rep.Recent[0].App != "0.1.0" {
		t.Fatalf("bad record %+v", rep.Recent[0])
	}
	raw, _ := json.Marshal(rep)
	if strings.Contains(string(raw), "sk-ant-secret") {
		t.Fatal("key stored in stats")
	}
}

func TestRejectsBadTokenAndBans(t *testing.T) {
	up := sseUpstream(t, nil)
	defer up.Close()
	_, srv := testRelay(t, up, nil)
	for i := 0; i < 5; i++ {
		resp := call(t, srv, "POST", "/v1/p/anthropic/messages", `{}`, map[string]string{"X-Tarn-Token": "wrong"})
		resp.Body.Close()
		if resp.StatusCode != 401 {
			t.Fatalf("want 401, got %d", resp.StatusCode)
		}
	}
	resp := call(t, srv, "POST", "/v1/p/anthropic/messages", `{}`, nil)
	resp.Body.Close()
	if resp.StatusCode != 429 {
		t.Fatalf("banned ip should get 429, got %d", resp.StatusCode)
	}
}

func TestOnlyKnownPaths(t *testing.T) {
	up := sseUpstream(t, nil)
	defer up.Close()
	_, srv := testRelay(t, up, nil)
	cases := []struct{ method, path string }{
		{"POST", "/v1/p/anthropic/files"},
		{"POST", "/v1/p/evil/messages"},
		{"GET", "/v1/p/anthropic/messages"},
		{"POST", "/v1/p/anthropic/models"},
		{"POST", "/v1/p/anthropic/../../etc/passwd"},
		{"POST", "/v1/p/openai/chat/completions/../../admin"},
		{"GET", "/v1/p/openai/key"},
		{"POST", "/v1/p/openrouter/key"},
	}
	for _, c := range cases {
		resp := call(t, srv, c.method, c.path, `{}`, nil)
		resp.Body.Close()
		if resp.StatusCode == 200 {
			t.Fatalf("%s %s should be refused", c.method, c.path)
		}
	}
}

func TestBodyLimit(t *testing.T) {
	up := sseUpstream(t, nil)
	defer up.Close()
	_, srv := testRelay(t, up, nil)
	big := `{"model":"x","pad":"` + strings.Repeat("a", 2<<20) + `"}`
	resp := call(t, srv, "POST", "/v1/p/anthropic/messages", big, nil)
	resp.Body.Close()
	if resp.StatusCode != 413 {
		t.Fatalf("want 413, got %d", resp.StatusCode)
	}
}

func TestConcurrencyPerDevice(t *testing.T) {
	release := make(chan struct{})
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(200)
		w.(http.Flusher).Flush()
		<-release
	}))
	defer up.Close()
	_, srv := testRelay(t, up, nil)
	var wg sync.WaitGroup
	codes := make(chan int, 6)
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			resp := call(t, srv, "POST", "/v1/p/anthropic/messages", `{"model":"m"}`, nil)
			codes <- resp.StatusCode
			if resp.StatusCode == 200 {
				io.Copy(io.Discard, resp.Body)
			}
			resp.Body.Close()
		}()
	}
	time.Sleep(400 * time.Millisecond)
	close(release)
	wg.Wait()
	close(codes)
	ok, limited := 0, 0
	for c := range codes {
		if c == 200 {
			ok++
		} else if c == 429 {
			limited++
		}
	}
	if ok != 3 || limited != 3 {
		t.Fatalf("want 3 ok and 3 limited, got %d and %d", ok, limited)
	}
}

func TestRateLimit(t *testing.T) {
	up := sseUpstream(t, nil)
	defer up.Close()
	_, srv := testRelay(t, up, func(c *config) { c.DeviceBurst = 3; c.DevicePerMinute = 1 })
	statuses := []int{}
	for i := 0; i < 5; i++ {
		resp := call(t, srv, "POST", "/v1/p/anthropic/messages", `{"model":"m"}`, nil)
		io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		statuses = append(statuses, resp.StatusCode)
	}
	if statuses[2] != 200 || statuses[3] != 429 || statuses[4] != 429 {
		t.Fatalf("unexpected %v", statuses)
	}
}

func TestBlockedDevice(t *testing.T) {
	up := sseUpstream(t, nil)
	defer up.Close()
	r, srv := testRelay(t, up, nil)
	r.stats.setBlocked("device-aaaa-bbbb", true)
	resp := call(t, srv, "POST", "/v1/p/anthropic/messages", `{"model":"m"}`, nil)
	resp.Body.Close()
	if resp.StatusCode != 403 {
		t.Fatalf("want 403, got %d", resp.StatusCode)
	}
}

func TestCorsPreflight(t *testing.T) {
	up := sseUpstream(t, nil)
	defer up.Close()
	_, srv := testRelay(t, up, nil)
	req, _ := http.NewRequest("OPTIONS", srv.URL+"/v1/p/anthropic/messages", nil)
	req.Header.Set("Origin", "https://localhost")
	resp, _ := http.DefaultClient.Do(req)
	resp.Body.Close()
	if resp.StatusCode != 204 || resp.Header.Get("Access-Control-Allow-Origin") != "https://localhost" {
		t.Fatalf("preflight failed %d", resp.StatusCode)
	}
	req.Header.Set("Origin", "https://evil.example")
	resp, _ = http.DefaultClient.Do(req)
	resp.Body.Close()
	if resp.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Fatal("foreign origin allowed")
	}
}

func TestSilentUpstreamIsCut(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(200)
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
		case <-time.After(10 * time.Second):
		}
	}))
	defer up.Close()
	r, srv := testRelay(t, up, func(c *config) { c.UpstreamSilence = 300 * time.Millisecond })
	started := time.Now()
	resp := call(t, srv, "POST", "/v1/p/anthropic/messages", `{"model":"m"}`, nil)
	io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	if time.Since(started) > 3*time.Second {
		t.Fatal("silent upstream not cut")
	}
	time.Sleep(50 * time.Millisecond)
	if r.stats.report().Recent[0].Err != "upstream-cut" {
		t.Fatalf("want upstream-cut, got %+v", r.stats.report().Recent[0])
	}
}

func TestAdmin(t *testing.T) {
	up := sseUpstream(t, nil)
	defer up.Close()
	r, srv := testRelay(t, up, nil)
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, _ := client.Get(srv.URL + "/admin/api")
	resp.Body.Close()
	if resp.StatusCode != 401 {
		t.Fatal("admin api open without key")
	}
	resp, _ = client.Get(srv.URL + "/admin?key=wrong")
	resp.Body.Close()
	if resp.StatusCode != 401 {
		t.Fatal("wrong admin key accepted")
	}
	resp, _ = client.Get(srv.URL + "/admin?key=admin-key-0123456789")
	resp.Body.Close()
	cookies := resp.Cookies()
	if resp.StatusCode != 303 || len(cookies) != 1 {
		t.Fatalf("login failed %d", resp.StatusCode)
	}
	req, _ := http.NewRequest("POST", srv.URL+"/admin/block", bytes.NewReader([]byte(`{"device":"device-aaaa-bbbb","blocked":true}`)))
	req.AddCookie(cookies[0])
	req.Header.Set("X-Tarn-Admin", "1")
	resp, _ = client.Do(req)
	resp.Body.Close()
	if resp.StatusCode != 200 || !r.stats.isBlocked("device-aaaa-bbbb") {
		t.Fatal("block failed")
	}
	req, _ = http.NewRequest("GET", srv.URL+"/admin/api", nil)
	req.AddCookie(cookies[0])
	resp, _ = client.Do(req)
	var rep report
	json.NewDecoder(resp.Body).Decode(&rep)
	resp.Body.Close()
	if rep.Version != version {
		t.Fatal("report broken")
	}
}

func TestUsageMeterSplitLines(t *testing.T) {
	m := newUsageMeter()
	stream := "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":100}}}\n\ndata: {\"choices\":[],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":42}}\n"
	for i := 0; i < len(stream); i += 7 {
		end := i + 7
		if end > len(stream) {
			end = len(stream)
		}
		m.feed([]byte(stream[i:end]))
	}
	in, out := m.totals()
	if in != 100 || out != 42 {
		t.Fatalf("got %d %d", in, out)
	}
}

func TestStatsPersist(t *testing.T) {
	dir := t.TempDir()
	s, _ := openStats(dir)
	s.add(record{At: time.Now(), Device: "device-1234-5678", Provider: "openai", Model: "gpt", Status: 200, In: 3, Out: 4})
	s.setBlocked("device-zzzz-9999", true)
	s.save()
	again, _ := openStats(dir)
	if again.report().Today.Requests != 1 || !again.isBlocked("device-zzzz-9999") {
		t.Fatal("stats not persisted")
	}
}

func TestBodyBudget(t *testing.T) {
	release := make(chan struct{})
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		<-release
		w.WriteHeader(200)
	}))
	defer up.Close()
	r, srv := testRelay(t, up, func(c *config) { c.BodyBudget = 1 << 20; c.MaxBody = 1 << 20 })
	if !r.reserveBody(900 << 10) {
		t.Fatal("reserve failed")
	}
	resp := call(t, srv, "POST", "/v1/p/anthropic/messages", `{"model":"m","pad":"`+strings.Repeat("a", 200<<10)+`"}`, nil)
	resp.Body.Close()
	if resp.StatusCode != 503 {
		t.Fatalf("want 503 when budget is spent, got %d", resp.StatusCode)
	}
	r.releaseBody(900 << 10)
	close(release)
	resp = call(t, srv, "POST", "/v1/p/anthropic/messages", `{"model":"m"}`, nil)
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("want 200 after release, got %d", resp.StatusCode)
	}
	if r.bodyUsed != 0 {
		t.Fatalf("budget leaked: %d", r.bodyUsed)
	}
}
