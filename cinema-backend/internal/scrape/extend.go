package scrape

import (
	"context"
	"strings"
	"time"
)

// Extension lists the films a relay cinema is also scraped for past DefaultDays, up to
// ServerDays. Only matching shows are kept, so the extra requests buy just those films.
type Extension struct {
	// Films are lower-case substrings of the cinema's own film title ("dune").
	Films []string
}

// Match reports whether a film title is one of the extension's films.
func (x *Extension) Match(film string) bool {
	f := strings.ToLower(film)
	for _, m := range x.Films {
		if strings.Contains(f, m) {
			return true
		}
	}
	return false
}

// extendGap is how many days in a row without a matching show end the extended scan:
// cinemas publish contiguously, so that is where the film's published run ends.
const extendGap = 2

// ExtendPause spaces the extended requests out (a var so tests needn't wait).
var ExtendPause = 1500 * time.Millisecond

// FetchExtended scrapes c one day at a time from the day after its relay window (from +
// DefaultDays) to the server window's end, keeping only c.Extend's films. It stops after
// extendGap days in a row with none, so a run that's ended costs only a couple of requests.
func FetchExtended(ctx context.Context, c Cinema, from time.Time, timeout time.Duration) ([]Show, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	s, err := NewSession(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer s.Close()
	out := []Show{}
	gap := 0
	last := from.AddDate(0, 0, ServerDays-1)
	for d := from.AddDate(0, 0, DefaultDays); !d.After(last) && gap < extendGap; d = d.AddDate(0, 0, 1) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		shows, err := c.Fetch(s, d, d)
		if err != nil {
			return nil, err
		}
		n := 0
		for _, sh := range shows {
			sh.Normalize()
			if c.Extend.Match(sh.Film) && InWindow(sh.Start, d, d) {
				out = append(out, sh)
				n++
			}
		}
		if n == 0 {
			gap++
		} else {
			gap = 0
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(ExtendPause):
		}
	}
	return out, nil
}
