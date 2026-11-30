package main

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

const keepDays = 90
const keepRecent = 300
const keepDevices = 20000

type record struct {
	At       time.Time `json:"at"`
	Device   string    `json:"device"`
	IP       string    `json:"ip"`
	Provider string    `json:"provider"`
	Model    string    `json:"model"`
	App      string    `json:"app"`
	Status   int       `json:"status"`
	Ms       int64     `json:"ms"`
	In       int64     `json:"in"`
	Out      int64     `json:"out"`
	Sent     int64     `json:"sent"`
	Received int64     `json:"received"`
	Err      string    `json:"err,omitempty"`
}

type counter struct {
	Requests int64 `json:"requests"`
	Errors   int64 `json:"errors"`
	In       int64 `json:"in"`
	Out      int64 `json:"out"`
}

type day struct {
	counter
	Devices map[string]int64    `json:"devices"`
	Models  map[string]*counter `json:"models"`
}

type deviceInfo struct {
	counter
	First time.Time `json:"first"`
	Last  time.Time `json:"last"`
	IP    string    `json:"ip"`
	App   string    `json:"app"`
}

type snapshot struct {
	Days    map[string]*day        `json:"days"`
	Devices map[string]*deviceInfo `json:"devices"`
	Blocked map[string]time.Time   `json:"blocked"`
	Recent  []record               `json:"recent"`
}

type stats struct {
	mu    sync.Mutex
	path  string
	dirty bool
	data  snapshot
}

func openStats(dir string) (*stats, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	s := &stats{path: filepath.Join(dir, "stats.json")}
	s.data = snapshot{Days: map[string]*day{}, Devices: map[string]*deviceInfo{}, Blocked: map[string]time.Time{}}
	raw, err := os.ReadFile(s.path)
	if err == nil {
		var loaded snapshot
		if json.Unmarshal(raw, &loaded) == nil {
			if loaded.Days != nil {
				s.data.Days = loaded.Days
			}
			if loaded.Devices != nil {
				s.data.Devices = loaded.Devices
			}
			if loaded.Blocked != nil {
				s.data.Blocked = loaded.Blocked
			}
			s.data.Recent = loaded.Recent
		} else {
			log.Printf("stats.json не прочитан, начинаю заново")
		}
	}
	return s, nil
}

func isError(rec record) bool {
	return rec.Status >= 400 || rec.Status == 0 || rec.Err == "upstream-cut"
}

func (s *stats) add(rec record) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.dirty = true
	key := rec.At.UTC().Format("2006-01-02")
	d, ok := s.data.Days[key]
	if !ok {
		d = &day{Devices: map[string]int64{}, Models: map[string]*counter{}}
		s.data.Days[key] = d
		s.pruneDays()
	}
	failed := isError(rec)
	bump := func(c *counter) {
		c.Requests++
		c.In += rec.In
		c.Out += rec.Out
		if failed {
			c.Errors++
		}
	}
	bump(&d.counter)
	d.Devices[rec.Device]++
	model := rec.Provider + "/" + rec.Model
	if rec.Model == "" {
		model = rec.Provider
	}
	mc, ok := d.Models[model]
	if !ok {
		mc = &counter{}
		d.Models[model] = mc
	}
	bump(mc)
	dev, ok := s.data.Devices[rec.Device]
	if !ok {
		dev = &deviceInfo{First: rec.At}
		s.data.Devices[rec.Device] = dev
		s.pruneDevices()
	}
	bump(&dev.counter)
	dev.Last = rec.At
	dev.IP = rec.IP
	if rec.App != "" {
		dev.App = rec.App
	}
	s.data.Recent = append(s.data.Recent, rec)
	if len(s.data.Recent) > keepRecent {
		s.data.Recent = append([]record(nil), s.data.Recent[len(s.data.Recent)-keepRecent:]...)
	}
}

func (s *stats) pruneDays() {
	if len(s.data.Days) <= keepDays {
		return
	}
	keys := make([]string, 0, len(s.data.Days))
	for key := range s.data.Days {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys[:len(keys)-keepDays] {
		delete(s.data.Days, key)
	}
}

func (s *stats) pruneDevices() {
	if len(s.data.Devices) <= keepDevices {
		return
	}
	type aged struct {
		id   string
		last time.Time
	}
	list := make([]aged, 0, len(s.data.Devices))
	for id, info := range s.data.Devices {
		list = append(list, aged{id, info.Last})
	}
	sort.Slice(list, func(i, j int) bool { return list[i].last.Before(list[j].last) })
	for _, item := range list[:len(list)-keepDevices] {
		if _, blocked := s.data.Blocked[item.id]; !blocked {
			delete(s.data.Devices, item.id)
		}
	}
}

func (s *stats) isBlocked(device string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, ok := s.data.Blocked[device]
	return ok
}

func (s *stats) setBlocked(device string, blocked bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.dirty = true
	if blocked {
		s.data.Blocked[device] = time.Now().UTC()
	} else {
		delete(s.data.Blocked, device)
	}
}

func (s *stats) save() {
	s.mu.Lock()
	if !s.dirty {
		s.mu.Unlock()
		return
	}
	raw, err := json.Marshal(s.data)
	s.dirty = false
	s.mu.Unlock()
	if err != nil {
		log.Printf("stats: %v", err)
		return
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		log.Printf("stats: %v", err)
		return
	}
	if err := os.Rename(tmp, s.path); err != nil {
		log.Printf("stats: %v", err)
	}
}

type deviceRow struct {
	ID string `json:"id"`
	deviceInfo
	Blocked bool `json:"blocked"`
}

type report struct {
	Version  string              `json:"version"`
	Streams  int64               `json:"streams"`
	Today    counter             `json:"today"`
	TodayDev int                 `json:"todayDevices"`
	Week     counter             `json:"week"`
	WeekDev  int                 `json:"weekDevices"`
	Days     []dayRow            `json:"days"`
	Models   map[string]*counter `json:"models"`
	Devices  []deviceRow         `json:"devices"`
	Recent   []record            `json:"recent"`
	Bans     int                 `json:"bans"`
}

type dayRow struct {
	Date string `json:"date"`
	counter
	Devices int `json:"devices"`
}

func (s *stats) report() report {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	rep := report{Models: map[string]*counter{}}
	weekDevices := map[string]bool{}
	for i := 0; i < 30; i++ {
		key := now.AddDate(0, 0, -i).Format("2006-01-02")
		d, ok := s.data.Days[key]
		row := dayRow{Date: key}
		if ok {
			row.counter = d.counter
			row.Devices = len(d.Devices)
		}
		rep.Days = append(rep.Days, row)
		if !ok {
			continue
		}
		if i == 0 {
			rep.Today = d.counter
			rep.TodayDev = len(d.Devices)
		}
		if i < 7 {
			rep.Week.Requests += d.Requests
			rep.Week.Errors += d.Errors
			rep.Week.In += d.In
			rep.Week.Out += d.Out
			for id := range d.Devices {
				weekDevices[id] = true
			}
			for name, c := range d.Models {
				m, ok := rep.Models[name]
				if !ok {
					m = &counter{}
					rep.Models[name] = m
				}
				m.Requests += c.Requests
				m.Errors += c.Errors
				m.In += c.In
				m.Out += c.Out
			}
		}
	}
	rep.WeekDev = len(weekDevices)
	for id, info := range s.data.Devices {
		_, blocked := s.data.Blocked[id]
		rep.Devices = append(rep.Devices, deviceRow{ID: id, deviceInfo: *info, Blocked: blocked})
	}
	sort.Slice(rep.Devices, func(i, j int) bool { return rep.Devices[i].Last.After(rep.Devices[j].Last) })
	if len(rep.Devices) > 200 {
		rep.Devices = rep.Devices[:200]
	}
	for i := len(s.data.Recent) - 1; i >= 0 && len(rep.Recent) < 100; i-- {
		rep.Recent = append(rep.Recent, s.data.Recent[i])
	}
	return rep
}
