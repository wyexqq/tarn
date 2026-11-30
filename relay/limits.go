package main

import (
	"sync"
	"time"
)

type bucket struct {
	tokens float64
	last   time.Time
	active int
}

type limiter struct {
	mu        sync.Mutex
	perMinute float64
	burst     float64
	streams   int
	buckets   map[string]*bucket
	now       func() time.Time
}

func newLimiter(perMinute, burst float64, streams int) *limiter {
	return &limiter{perMinute: perMinute, burst: burst, streams: streams, buckets: map[string]*bucket{}, now: time.Now}
}

type verdict int

const (
	allowed verdict = iota
	tooFast
	tooMany
)

func (l *limiter) acquire(key string) verdict {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	b, ok := l.buckets[key]
	if !ok {
		b = &bucket{tokens: l.burst, last: now}
		l.buckets[key] = b
	}
	b.tokens += now.Sub(b.last).Minutes() * l.perMinute
	if b.tokens > l.burst {
		b.tokens = l.burst
	}
	b.last = now
	if b.active >= l.streams {
		return tooMany
	}
	if b.tokens < 1 {
		return tooFast
	}
	b.tokens--
	b.active++
	return allowed
}

func (l *limiter) release(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if b, ok := l.buckets[key]; ok && b.active > 0 {
		b.active--
	}
}

func (l *limiter) sweep() {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	for key, b := range l.buckets {
		if b.active == 0 && now.Sub(b.last) > 15*time.Minute {
			delete(l.buckets, key)
		}
	}
}

func (l *limiter) size() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.buckets)
}

type banList struct {
	mu      sync.Mutex
	limit   int
	window  time.Duration
	banFor  time.Duration
	strikes map[string][]time.Time
	banned  map[string]time.Time
	now     func() time.Time
}

func newBanList(limit int, banFor time.Duration) *banList {
	return &banList{limit: limit, window: 10 * time.Minute, banFor: banFor, strikes: map[string][]time.Time{}, banned: map[string]time.Time{}, now: time.Now}
}

func (b *banList) isBanned(ip string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	until, ok := b.banned[ip]
	if !ok {
		return false
	}
	if b.now().After(until) {
		delete(b.banned, ip)
		return false
	}
	return true
}

func (b *banList) strike(ip string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	now := b.now()
	kept := b.strikes[ip][:0]
	for _, at := range b.strikes[ip] {
		if now.Sub(at) < b.window {
			kept = append(kept, at)
		}
	}
	kept = append(kept, now)
	if len(kept) >= b.limit {
		b.banned[ip] = now.Add(b.banFor)
		delete(b.strikes, ip)
		return
	}
	b.strikes[ip] = kept
}

func (b *banList) sweep() {
	b.mu.Lock()
	defer b.mu.Unlock()
	now := b.now()
	for ip, until := range b.banned {
		if now.After(until) {
			delete(b.banned, ip)
		}
	}
	for ip, list := range b.strikes {
		if len(list) == 0 || now.Sub(list[len(list)-1]) > b.window {
			delete(b.strikes, ip)
		}
	}
}

func (b *banList) count() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.banned)
}
