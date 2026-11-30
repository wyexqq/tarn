package main

import (
	"bytes"
	"encoding/json"
)

const maxLine = 256 << 10

type usageMeter struct {
	pending []byte
	in      int64
	out     int64
	skip    bool
}

func newUsageMeter() *usageMeter {
	return &usageMeter{}
}

func (m *usageMeter) feed(chunk []byte) {
	for len(chunk) > 0 {
		idx := bytes.IndexByte(chunk, '\n')
		if idx < 0 {
			if !m.skip {
				m.pending = append(m.pending, chunk...)
				if len(m.pending) > maxLine {
					m.pending = m.pending[:0]
					m.skip = true
				}
			}
			return
		}
		if !m.skip {
			m.pending = append(m.pending, chunk[:idx]...)
			m.line(m.pending)
		}
		m.pending = m.pending[:0]
		m.skip = false
		chunk = chunk[idx+1:]
	}
}

type usageFields struct {
	InputTokens         *int64 `json:"input_tokens"`
	OutputTokens        *int64 `json:"output_tokens"`
	CacheReadTokens     *int64 `json:"cache_read_input_tokens"`
	CacheCreationTokens *int64 `json:"cache_creation_input_tokens"`
	PromptTokens        *int64 `json:"prompt_tokens"`
	CompletionTokens    *int64 `json:"completion_tokens"`
}

func (m *usageMeter) line(raw []byte) {
	data := bytes.TrimSpace(raw)
	if !bytes.HasPrefix(data, []byte("data:")) {
		return
	}
	data = bytes.TrimSpace(data[5:])
	if !bytes.Contains(data, []byte(`"usage"`)) {
		return
	}
	var event struct {
		Usage   *usageFields `json:"usage"`
		Message *struct {
			Usage *usageFields `json:"usage"`
		} `json:"message"`
	}
	if json.Unmarshal(data, &event) != nil {
		return
	}
	apply := func(u *usageFields) {
		if u == nil {
			return
		}
		if u.InputTokens != nil {
			total := *u.InputTokens
			if u.CacheReadTokens != nil {
				total += *u.CacheReadTokens
			}
			if u.CacheCreationTokens != nil {
				total += *u.CacheCreationTokens
			}
			if total > m.in {
				m.in = total
			}
		}
		if u.OutputTokens != nil && *u.OutputTokens > m.out {
			m.out = *u.OutputTokens
		}
		if u.PromptTokens != nil && *u.PromptTokens > m.in {
			m.in = *u.PromptTokens
		}
		if u.CompletionTokens != nil && *u.CompletionTokens > m.out {
			m.out = *u.CompletionTokens
		}
	}
	if event.Message != nil {
		apply(event.Message.Usage)
	}
	apply(event.Usage)
}

func (m *usageMeter) totals() (int64, int64) {
	if len(m.pending) > 0 && !m.skip {
		m.line(m.pending)
		m.pending = m.pending[:0]
	}
	return m.in, m.out
}
