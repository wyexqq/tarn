package main

import (
	"errors"
	"os"
	"strconv"
	"time"
)

const version = "1.0.0"

type config struct {
	Listen           string
	AppToken         string
	AdminKey         string
	DataDir          string
	MaxBody          int64
	BodyBudget       int64
	GlobalStreams    int
	IPStreams        int
	DeviceStreams    int
	IPPerMinute      float64
	DevicePerMinute  float64
	IPBurst          float64
	DeviceBurst      float64
	BadTokenLimit    int
	BanFor           time.Duration
	RequestLimit     time.Duration
	UpstreamSilence  time.Duration
	UpstreamOverride string
}

func envInt(name string, fallback int) int {
	if value, err := strconv.Atoi(os.Getenv(name)); err == nil && value > 0 {
		return value
	}
	return fallback
}

func loadConfig() (config, error) {
	cfg := config{
		Listen:           os.Getenv("TARN_LISTEN"),
		AppToken:         os.Getenv("TARN_APP_TOKEN"),
		AdminKey:         os.Getenv("TARN_ADMIN_KEY"),
		DataDir:          os.Getenv("TARN_DATA"),
		MaxBody:          int64(envInt("TARN_MAX_BODY_MB", 25)) << 20,
		BodyBudget:       int64(envInt("TARN_BODY_BUDGET_MB", 160)) << 20,
		GlobalStreams:    envInt("TARN_GLOBAL_STREAMS", 300),
		IPStreams:        envInt("TARN_IP_STREAMS", 8),
		DeviceStreams:    envInt("TARN_DEVICE_STREAMS", 6),
		IPPerMinute:      float64(envInt("TARN_IP_PER_MINUTE", 120)),
		DevicePerMinute:  float64(envInt("TARN_DEVICE_PER_MINUTE", 90)),
		IPBurst:          float64(envInt("TARN_IP_BURST", 40)),
		DeviceBurst:      float64(envInt("TARN_DEVICE_BURST", 30)),
		BadTokenLimit:    envInt("TARN_BAD_TOKEN_LIMIT", 20),
		BanFor:           time.Duration(envInt("TARN_BAN_MINUTES", 60)) * time.Minute,
		RequestLimit:     time.Duration(envInt("TARN_REQUEST_MINUTES", 30)) * time.Minute,
		UpstreamSilence:  time.Duration(envInt("TARN_SILENCE_SECONDS", 300)) * time.Second,
		UpstreamOverride: os.Getenv("TARN_UPSTREAM_OVERRIDE"),
	}
	if cfg.Listen == "" {
		cfg.Listen = "127.0.0.1:8097"
	}
	if cfg.DataDir == "" {
		cfg.DataDir = "data"
	}
	if len(cfg.AppToken) < 24 {
		return cfg, errors.New("TARN_APP_TOKEN не задан или короче 24 символов")
	}
	if len(cfg.AdminKey) < 16 {
		return cfg, errors.New("TARN_ADMIN_KEY не задан или короче 16 символов")
	}
	return cfg, nil
}
