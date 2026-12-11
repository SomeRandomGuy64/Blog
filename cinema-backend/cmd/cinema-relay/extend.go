package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"fazon.nexus/cinema/internal/scrape"
)

// extendEvery is how often a cinema's extended days are fetched again. Between fetches the
// cached shows are reused, so the extra requests happen about once a day, not every run.
const extendEvery = 20 * time.Hour

type extendCache struct {
	Fetched time.Time     `json:"fetched"`
	Shows   []scrape.Show `json:"shows"`
}

// addExtended appends each extension cinema's far-off shows (see scrape.Extension) to its
// result, from a cache younger than extendEvery or a fresh fetch. A failed fetch falls back to
// the cache, however old, and never fails the cinema's normal result.
func addExtended(ctx context.Context, cinemas []scrape.Cinema, results []scrape.Result, from time.Time, timeout time.Duration) {
	byName := map[string]scrape.Cinema{}
	for _, c := range cinemas {
		byName[c.Name] = c
	}
	for i, r := range results {
		c, ok := byName[r.Name]
		if !ok || c.Extend == nil || !c.Relay || r.Error != "" {
			continue
		}
		shows, how := extended(ctx, c, from, timeout)
		// the normal fetch already covers up to from+DefaultDays-1
		edge := from.AddDate(0, 0, scrape.DefaultDays)
		last := from.AddDate(0, 0, scrape.ServerDays-1)
		n := 0
		for _, s := range shows {
			if scrape.InWindow(s.Start, edge, last) {
				results[i].Shows = append(results[i].Shows, s)
				n++
			}
		}
		fmt.Fprintf(os.Stderr, "ext %-36s %5d shows past day %d (%s)\n", c.Name, n, scrape.DefaultDays, how)
	}
}

func extended(ctx context.Context, c scrape.Cinema, from time.Time, timeout time.Duration) ([]scrape.Show, string) {
	path := extendPath(c.Name)
	var cache extendCache
	haveCache := false
	if b, err := os.ReadFile(path); err == nil && json.Unmarshal(b, &cache) == nil {
		haveCache = true
		if time.Since(cache.Fetched) < extendEvery {
			return cache.Shows, "cached " + cache.Fetched.Local().Format("02 Jan 15:04")
		}
	}
	shows, err := scrape.FetchExtended(ctx, c, from, timeout)
	if err != nil {
		if haveCache {
			return cache.Shows, "fetch failed, using cache: " + err.Error()
		}
		return nil, "fetch failed: " + err.Error()
	}
	cache = extendCache{Fetched: time.Now().UTC().Truncate(time.Second), Shows: shows}
	if b, err := json.Marshal(cache); err == nil {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err == nil {
			_ = os.WriteFile(path, b, 0o644)
		}
	}
	return shows, "fetched"
}

func extendPath(name string) string {
	dir, err := os.UserCacheDir()
	if err != nil {
		dir = os.TempDir()
	}
	file := strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' {
			return r
		}
		return '-'
	}, name)
	return filepath.Join(dir, "cinema-relay", "extended", file+".json")
}
