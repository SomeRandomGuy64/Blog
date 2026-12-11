package scrape

import (
	"context"
	"testing"
	"time"
)

func TestFetchExtended(t *testing.T) {
	ExtendPause = 0
	from := time.Date(2026, 12, 11, 0, 0, 0, 0, time.UTC)
	var asked []string
	// Dune on days 16–19 and 21 (after a one-day gap), nothing after; other films every day.
	dune := map[int]bool{16: true, 17: true, 18: true, 19: true, 21: true}
	c := Cinema{Name: "Vue X", Relay: true, Extend: &Extension{Films: []string{"dune"}},
		Fetch: func(s *Session, f, to time.Time) ([]Show, error) {
			if !f.Equal(to) {
				t.Fatalf("asked for a range %v..%v, want one day", f, to)
			}
			asked = append(asked, f.Format(DateFmt))
			day := int(f.Sub(from).Hours() / 24)
			out := []Show{{Film: "Wicked", Start: f.Format(DateFmt) + "T12:00:00"}}
			if dune[day] {
				out = append(out, Show{Film: "Dune: Part Three", Start: f.Format(DateFmt) + "T20:00:00"})
			}
			return out, nil
		}}
	shows, err := FetchExtended(context.Background(), c, from, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if asked[0] != "2026-12-27" {
		t.Errorf("first day %s, want 2026-12-27 (day after the 16-day window)", asked[0])
	}
	// days 16..19 hit, 20 miss, 21 hit, 22+23 miss → stop: 8 requests
	if len(asked) != 8 {
		t.Errorf("%d requests %v, want 8", len(asked), asked)
	}
	if len(shows) != 5 {
		t.Errorf("%d shows, want 5", len(shows))
	}
	for _, s := range shows {
		if s.Film != "Dune: Part Three" || len(s.Start) != 16 {
			t.Errorf("unexpected show %+v", s)
		}
	}
}

func TestExtensionMatch(t *testing.T) {
	x := &Extension{Films: []string{"dune"}}
	for f, want := range map[string]bool{"Dune: Part Three": true, "DUNE (70mm)": true, "Wicked": false} {
		if x.Match(f) != want {
			t.Errorf("Match(%q) = %v", f, !want)
		}
	}
}
