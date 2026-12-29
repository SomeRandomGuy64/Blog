package venues

import (
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/PuerkitoBio/goquery"

	"fazon.nexus/cinema/internal/scrape"
)

// "Fri 8 Jan 2027 19:30 - 22:00" (the end is missing on some Ticket Tailor events)
var mwDateRe = regexp.MustCompile(`(\d{1,2}) ([A-Z][a-z]{2})[a-z]* (\d{4}) (\d{1,2}:\d{2})(?: - (\d{1,2}:\d{2}))?`)

const (
	midweekURL = "https://www.tickettailor.com/events/midweekcinema"
	// The Plaza, Camden: where every screening is now. The club used to tour pubs, and a screening
	// somewhere else would get the wrong travel times, so those are left out.
	midweekPostcode = "NW1 7PG"
)

// Midweek scrapes Midweek Cinema's Ticket Tailor page, which lists every event on sale in one request.
func Midweek(s *scrape.Session, from, to time.Time) ([]scrape.Show, error) {
	r, err := s.GetOK(midweekURL)
	if err != nil {
		return nil, err
	}
	doc, err := r.Doc()
	if err != nil {
		return nil, err
	}
	return midweekParse(doc, from, to)
}

func midweekParse(doc *goquery.Document, from, to time.Time) ([]scrape.Show, error) {
	var out []scrape.Show
	var ferr error
	doc.Find("li.events-listing__item").EachWithBreak(func(_ int, li *goquery.Selection) bool {
		a, when := li.Find("a.event__link").First(), scrape.Squash(scrape.TextS(li.Find(".event-meta__date").First()))
		if a.Length() == 0 || !strings.Contains(scrape.TextS(li.Find(".event-meta__location")), midweekPostcode) {
			return true
		}
		m := mwDateRe.FindStringSubmatch(when)
		if m == nil {
			ferr = fmt.Errorf("Midweek Cinema: no date in %q", when)
			return false
		}
		st, err := time.Parse("2 Jan 2006 15:04", strings.Join(m[1:5], " "))
		if err != nil {
			ferr = fmt.Errorf("Midweek Cinema: %w", err)
			return false
		}
		if !inRange(scrape.Day(st), from, to) {
			return true
		}
		sh := scrape.Show{Film: scrape.TextS(a), Start: st.Format(scrape.TimeFmt), URL: "https://www.tickettailor.com" + scrape.Attr(a, "href")}
		if m[5] != "" {
			en, err := time.Parse("2 Jan 2006 15:04", strings.Join(m[1:4], " ")+" "+m[5])
			if err != nil {
				ferr = fmt.Errorf("Midweek Cinema: %w", err)
				return false
			}
			if !en.After(st) { // past midnight
				en = en.AddDate(0, 0, 1)
			}
			sh.End = en.Format(scrape.TimeFmt)
		}
		out = append(out, sh)
		return true
	})
	return out, ferr
}
