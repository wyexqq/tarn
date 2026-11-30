package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type provider struct {
	base  string
	paths []string
	auth  string
}

var providers = map[string]provider{
	"anthropic":  {base: "https://api.anthropic.com/v1", paths: []string{"messages", "messages/count_tokens", "models"}, auth: "anthropic"},
	"openai":     {base: "https://api.openai.com/v1", paths: []string{"chat/completions", "models"}},
	"google":     {base: "https://generativelanguage.googleapis.com/v1beta/openai", paths: []string{"chat/completions", "models"}},
	"openrouter": {base: "https://openrouter.ai/api/v1", paths: []string{"chat/completions", "models", "key"}},
	"xai":        {base: "https://api.x.ai/v1", paths: []string{"chat/completions", "models"}},
	"groq":       {base: "https://api.groq.com/openai/v1", paths: []string{"chat/completions", "models"}},
	"deepseek":   {base: "https://api.deepseek.com/v1", paths: []string{"chat/completions", "models"}},
	"mistral":    {base: "https://api.mistral.ai/v1", paths: []string{"chat/completions", "models"}},
}

var forwardRequestHeaders = []string{"Authorization", "X-Api-Key", "Anthropic-Version", "Anthropic-Beta", "Content-Type", "Accept"}
var forwardResponseHeaders = []string{"Content-Type", "Retry-After", "Request-Id", "X-Request-Id"}

var deviceRe = regexp.MustCompile(`^[A-Za-z0-9-]{8,64}$`)
var originRe = regexp.MustCompile(`^(https?://(localhost|127\.0\.0\.1)(:\d{1,5})?|capacitor://localhost)$`)
var appVersionRe = regexp.MustCompile(`^[0-9A-Za-z.\-]{1,24}$`)

type relay struct {
	cfg       config
	client    *http.Client
	ipLimit   *limiter
	devLimit  *limiter
	bans      *banList
	stats     *stats
	inflight  atomic.Int64
	slots     chan struct{}
	bodyMu    sync.Mutex
	bodyUsed  int64
	upstreams map[string]provider
}

func newRelay(cfg config) (*relay, error) {
	st, err := openStats(cfg.DataDir)
	if err != nil {
		return nil, err
	}
	transport := &http.Transport{
		Proxy:                 nil,
		DialContext:           (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 10 * time.Minute,
		MaxIdleConns:          200,
		MaxIdleConnsPerHost:   50,
		IdleConnTimeout:       90 * time.Second,
		ForceAttemptHTTP2:     true,
	}
	ups := map[string]provider{}
	for id, p := range providers {
		if cfg.UpstreamOverride != "" {
			p.base = strings.TrimRight(cfg.UpstreamOverride, "/") + "/" + id
		}
		ups[id] = p
	}
	return &relay{
		cfg:       cfg,
		client:    &http.Client{Transport: transport},
		ipLimit:   newLimiter(cfg.IPPerMinute, cfg.IPBurst, cfg.IPStreams),
		devLimit:  newLimiter(cfg.DevicePerMinute, cfg.DeviceBurst, cfg.DeviceStreams),
		bans:      newBanList(cfg.BadTokenLimit, cfg.BanFor),
		stats:     st,
		slots:     make(chan struct{}, cfg.GlobalStreams),
		upstreams: ups,
	}, nil
}

func (r *relay) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/health", r.health)
	mux.HandleFunc("/v1/p/", r.proxy)
	mux.HandleFunc("/admin", r.adminPage)
	mux.HandleFunc("/admin/api", r.adminAPI)
	mux.HandleFunc("/admin/block", r.adminBlock)
	mux.HandleFunc("/", func(w http.ResponseWriter, req *http.Request) {
		writeError(w, http.StatusNotFound, "Не найдено")
	})
	return mux
}

func (r *relay) persistLoop() {
	ticker := time.NewTicker(time.Minute)
	for range ticker.C {
		r.ipLimit.sweep()
		r.devLimit.sweep()
		r.bans.sweep()
		r.stats.save()
	}
}

func writeError(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Tarn-Relay", "1")
	w.WriteHeader(status)
	body, _ := json.Marshal(map[string]any{"error": map[string]any{"type": "relay", "message": message}})
	_, _ = w.Write(body)
}

func clientIP(req *http.Request) string {
	if forwarded := req.Header.Get("X-Forwarded-For"); forwarded != "" {
		parts := strings.Split(forwarded, ",")
		if ip := strings.TrimSpace(parts[len(parts)-1]); net.ParseIP(ip) != nil {
			return ip
		}
	}
	host, _, err := net.SplitHostPort(req.RemoteAddr)
	if err != nil {
		return req.RemoteAddr
	}
	return host
}

func ipKey(ip string) string {
	parsed := net.ParseIP(ip)
	if parsed == nil {
		return ip
	}
	if v4 := parsed.To4(); v4 != nil {
		return v4.String()
	}
	return parsed.Mask(net.CIDRMask(64, 128)).String()
}

func (r *relay) cors(w http.ResponseWriter, req *http.Request) {
	origin := req.Header.Get("Origin")
	if origin == "" || !originRe.MatchString(origin) {
		return
	}
	h := w.Header()
	h.Set("Access-Control-Allow-Origin", origin)
	h.Set("Vary", "Origin")
	h.Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	h.Set("Access-Control-Allow-Headers", "Authorization, X-Api-Key, Anthropic-Version, Anthropic-Beta, Content-Type, Accept, X-Tarn-Token, X-Tarn-Device, X-Tarn-Version")
	h.Set("Access-Control-Expose-Headers", "Retry-After, X-Tarn-Relay")
	h.Set("Access-Control-Max-Age", "86400")
}

func (r *relay) health(w http.ResponseWriter, req *http.Request) {
	r.cors(w, req)
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "version": version, "streams": r.inflight.Load()})
}

func (r *relay) tokenOK(req *http.Request) bool {
	given := req.Header.Get("X-Tarn-Token")
	return subtle.ConstantTimeCompare([]byte(given), []byte(r.cfg.AppToken)) == 1
}

func (r *relay) proxy(w http.ResponseWriter, req *http.Request) {
	started := time.Now()
	r.cors(w, req)
	if req.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if req.Method != http.MethodGet && req.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "Метод не поддерживается")
		return
	}
	ip := ipKey(clientIP(req))
	if r.bans.isBanned(ip) {
		writeError(w, http.StatusTooManyRequests, "Слишком много неверных запросов, попробуй позже")
		return
	}
	if !r.tokenOK(req) {
		r.bans.strike(ip)
		writeError(w, http.StatusUnauthorized, "Нужна свежая версия Tarn")
		return
	}
	device := req.Header.Get("X-Tarn-Device")
	if !deviceRe.MatchString(device) {
		writeError(w, http.StatusBadRequest, "Нет идентификатора устройства")
		return
	}
	if r.stats.isBlocked(device) {
		writeError(w, http.StatusForbidden, "Доступ к серверу закрыт")
		return
	}
	rest := strings.TrimPrefix(req.URL.Path, "/v1/p/")
	providerID, path, ok := strings.Cut(rest, "/")
	p, known := r.upstreams[providerID]
	if !ok || !known || !allowedPath(p, path, req.Method) {
		writeError(w, http.StatusNotFound, "Такого адреса нет")
		return
	}
	select {
	case r.slots <- struct{}{}:
	default:
		writeError(w, http.StatusServiceUnavailable, "Сервер занят, попробуй через минуту")
		return
	}
	defer func() { <-r.slots }()
	if v := r.ipLimit.acquire(ip); v != allowed {
		w.Header().Set("Retry-After", "20")
		writeError(w, http.StatusTooManyRequests, limitMessage(v))
		return
	}
	defer r.ipLimit.release(ip)
	if v := r.devLimit.acquire(device); v != allowed {
		w.Header().Set("Retry-After", "20")
		writeError(w, http.StatusTooManyRequests, limitMessage(v))
		return
	}
	defer r.devLimit.release(device)
	r.inflight.Add(1)
	defer r.inflight.Add(-1)

	var body []byte
	var reserved int64
	defer func() {
		if reserved > 0 {
			r.releaseBody(reserved)
		}
	}()
	if req.Method == http.MethodPost {
		if req.ContentLength > r.cfg.MaxBody {
			writeError(w, http.StatusRequestEntityTooLarge, fmt.Sprintf("Запрос больше %d МБ", r.cfg.MaxBody>>20))
			return
		}
		reserved = r.cfg.MaxBody
		if req.ContentLength >= 0 {
			reserved = req.ContentLength
		}
		if !r.reserveBody(reserved) {
			reserved = 0
			w.Header().Set("Retry-After", "10")
			writeError(w, http.StatusServiceUnavailable, "Сервер занят, попробуй через минуту")
			return
		}
		limited := http.MaxBytesReader(w, req.Body, r.cfg.MaxBody)
		read, err := io.ReadAll(limited)
		if err != nil {
			var tooBig *http.MaxBytesError
			if errors.As(err, &tooBig) {
				writeError(w, http.StatusRequestEntityTooLarge, fmt.Sprintf("Запрос больше %d МБ", r.cfg.MaxBody>>20))
				return
			}
			writeError(w, http.StatusBadRequest, "Запрос оборвался")
			return
		}
		body = read
	}
	model := modelOf(body)
	appVersion := req.Header.Get("X-Tarn-Version")
	if !appVersionRe.MatchString(appVersion) {
		appVersion = ""
	}
	rec := record{At: started, Device: device, IP: maskIP(ip), Provider: providerID, Model: model, App: appVersion, Sent: int64(len(body))}
	defer func() {
		rec.Ms = time.Since(started).Milliseconds()
		r.stats.add(rec)
	}()

	ctx, cancel := context.WithTimeout(req.Context(), r.cfg.RequestLimit)
	defer cancel()
	target := p.base + "/" + path
	if req.URL.RawQuery != "" {
		target += "?" + req.URL.RawQuery
	}
	upReq, err := http.NewRequestWithContext(ctx, req.Method, target, bytes.NewReader(body))
	if err != nil {
		rec.Status = 502
		writeError(w, http.StatusBadGateway, "Не получилось собрать запрос")
		return
	}
	for _, name := range forwardRequestHeaders {
		if value := req.Header.Get(name); value != "" {
			upReq.Header.Set(name, value)
		}
	}
	upReq.Header.Set("User-Agent", "Tarn/"+version)
	upResp, err := r.client.Do(upReq)
	body = nil
	upReq.Body = nil
	upReq.GetBody = nil
	if reserved > 0 {
		r.releaseBody(reserved)
		reserved = 0
	}
	if err != nil {
		rec.Status = 502
		rec.Err = "upstream"
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			writeError(w, http.StatusGatewayTimeout, "Провайдер слишком долго не отвечает")
			return
		}
		if req.Context().Err() != nil {
			return
		}
		writeError(w, http.StatusBadGateway, "Не удалось связаться с провайдером")
		return
	}
	defer upResp.Body.Close()
	rec.Status = upResp.StatusCode
	for _, name := range forwardResponseHeaders {
		if value := upResp.Header.Get(name); value != "" {
			w.Header().Set(name, value)
		}
	}
	for name, values := range upResp.Header {
		if strings.HasPrefix(strings.ToLower(name), "anthropic-ratelimit-") || strings.HasPrefix(strings.ToLower(name), "x-ratelimit-") {
			w.Header()[name] = values
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(upResp.StatusCode)
	flusher, _ := w.(http.Flusher)
	meter := newUsageMeter()
	watchdog := time.AfterFunc(r.cfg.UpstreamSilence, cancel)
	defer watchdog.Stop()
	buf := make([]byte, 32<<10)
	for {
		n, readErr := upResp.Body.Read(buf)
		if n > 0 {
			watchdog.Reset(r.cfg.UpstreamSilence)
			chunk := buf[:n]
			rec.Received += int64(n)
			meter.feed(chunk)
			if _, writeErr := w.Write(chunk); writeErr != nil {
				rec.Err = "client-gone"
				break
			}
			if flusher != nil {
				flusher.Flush()
			}
		}
		if readErr != nil {
			if !errors.Is(readErr, io.EOF) {
				if req.Context().Err() != nil {
					rec.Err = "client-gone"
				} else {
					rec.Err = "upstream-cut"
				}
			}
			break
		}
	}
	rec.In, rec.Out = meter.totals()
}

func (r *relay) reserveBody(size int64) bool {
	r.bodyMu.Lock()
	defer r.bodyMu.Unlock()
	if r.bodyUsed+size > r.cfg.BodyBudget {
		return false
	}
	r.bodyUsed += size
	return true
}

func (r *relay) releaseBody(size int64) {
	r.bodyMu.Lock()
	defer r.bodyMu.Unlock()
	r.bodyUsed -= size
	if r.bodyUsed < 0 {
		r.bodyUsed = 0
	}
}

func limitMessage(v verdict) string {
	if v == tooMany {
		return "Слишком много одновременных запросов"
	}
	return "Слишком часто, подожди немного"
}

func allowedPath(p provider, path string, method string) bool {
	for _, allowed := range p.paths {
		if path == allowed {
			if allowed == "models" || allowed == "key" {
				return method == http.MethodGet
			}
			return method == http.MethodPost
		}
	}
	return false
}

func modelOf(body []byte) string {
	if len(body) == 0 {
		return ""
	}
	var head struct {
		Model string `json:"model"`
	}
	if json.Unmarshal(body, &head) != nil {
		return ""
	}
	model := head.Model
	if len(model) > 80 {
		model = model[:80]
	}
	return model
}

func maskIP(ip string) string {
	parsed := net.ParseIP(ip)
	if parsed == nil {
		return ""
	}
	if v4 := parsed.To4(); v4 != nil {
		return strconv.Itoa(int(v4[0])) + "." + strconv.Itoa(int(v4[1])) + "." + strconv.Itoa(int(v4[2])) + ".x"
	}
	return parsed.Mask(net.CIDRMask(48, 128)).String() + "/48"
}
