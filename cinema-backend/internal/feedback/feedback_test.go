package feedback

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestLimitZeroClosesPosting(t *testing.T) {
	defer func(n int) { Limit = n }(Limit)
	Limit = 0
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	_, st, err := s.Add("", "hello")
	if !errors.Is(err, ErrQuota) || len(st.Items) != 0 || st.Limit != 0 || st.Remaining != 0 {
		t.Fatalf("post with limit 0: %v %+v", err, st)
	}
}

func TestQuotaAndLimits(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 10, 18, 23, 59, 0, 0, time.UTC)
	s.Now = func() time.Time { return now }

	if _, _, err := s.Add("", "  \n\t "); !errors.Is(err, ErrEmpty) {
		t.Errorf("blank: %v", err)
	}
	if _, _, err := s.Add("", strings.Repeat("あ", MaxChars+1)); !errors.Is(err, ErrTooLong) {
		t.Errorf("1001 chars: %v", err)
	}
	if _, _, err := s.Add(strings.Repeat("x", MaxName+1), "hi"); !errors.Is(err, ErrName) {
		t.Errorf("long name: %v", err)
	}
	if _, _, err := s.Add("", strings.Repeat("あ", MaxChars)); err != nil {
		t.Errorf("exactly 1000 multibyte chars: %v", err)
	}
	for i := 1; i < Limit; i++ {
		if _, _, err := s.Add("Ann\x00", "line one\r\nline two\x07"); err != nil {
			t.Fatal(err)
		}
	}
	_, st, err := s.Add("", "one too many")
	if !errors.Is(err, ErrQuota) || st.Remaining != 0 || st.Used != Limit {
		t.Fatalf("6th post: %v %+v", err, st)
	}
	if want := time.Date(2026, 10, 19, 0, 0, 0, 0, time.UTC); !st.ResetsAt.Equal(want) {
		t.Errorf("resets_at %v, want %v", st.ResetsAt, want)
	}
	if it := st.Items[0]; it.Name != "Ann" || it.Text != "line one\nline two" {
		t.Errorf("cleaning: %+v", it)
	}

	// Deleting doesn't give the slot back.
	if ok, err := s.Delete(st.Items[0].ID); !ok || err != nil {
		t.Fatalf("delete: %v %v", ok, err)
	}
	if _, _, err := s.Add("", "still full"); !errors.Is(err, ErrQuota) {
		t.Errorf("after delete: %v", err)
	}

	// Persists across reopen, and the quota resets at 00:00 UTC.
	s2, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	now = now.Add(2 * time.Minute)
	s2.Now = func() time.Time { return now }
	st = s2.Status()
	if len(st.Items) != Limit-1 || st.Used != 0 || st.Remaining != Limit {
		t.Fatalf("next day: %+v", st)
	}
	if _, st, err = s2.Add("", "new day"); err != nil || st.Items[0].Text != "new day" || st.Remaining != Limit-1 {
		t.Fatalf("next day post: %v %+v", err, st)
	}
}

func TestReplies(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	it, _, err := s.Add("", "a question")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok, err := s.AddReply("nope", "Owner", "hi"); ok || err != nil {
		t.Errorf("reply to missing comment: %v %v", ok, err)
	}
	if _, _, err := s.AddReply(it.ID, "Owner", " \n "); !errors.Is(err, ErrEmpty) {
		t.Errorf("blank reply: %v", err)
	}
	if _, _, err := s.AddReply(it.ID, "Owner", strings.Repeat("あ", MaxReply+1)); !errors.Is(err, ErrReply) {
		t.Errorf("long reply: %v", err)
	}
	r1, ok, err := s.AddReply(it.ID, "Owner", "first\r\nanswer")
	if !ok || err != nil {
		t.Fatal(ok, err)
	}
	r2, _, _ := s.AddReply(it.ID, "Owner", "second")
	st := s.Status()
	if st.Used != 1 {
		t.Errorf("replies used the quota: %+v", st)
	}
	if got := st.Items[0].Replies; len(got) != 2 || got[0].Text != "first\nanswer" || got[1].ID != r2.ID {
		t.Fatalf("replies: %+v", got)
	}
	if ok, err := s.DeleteReply(it.ID, r1.ID); !ok || err != nil {
		t.Fatal(ok, err)
	}
	if ok, _ := s.DeleteReply(it.ID, r1.ID); ok {
		t.Error("deleted twice")
	}
	s2, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := s2.Status().Items[0].Replies; len(got) != 1 || got[0].ID != r2.ID {
		t.Errorf("after reopen: %+v", got)
	}
}

func TestVisitorReplies(t *testing.T) {
	defer func(n, r int) { Limit, ReplyLimit = n, r }(Limit, ReplyLimit)
	Limit, ReplyLimit = 1, 2
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 22, 23, 0, 0, 0, time.UTC)
	s.Now = func() time.Time { return now }
	it, _, err := s.Add("", "a question")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := s.AddVisitorReply(it.ID, "", "me too"); !errors.Is(err, ErrNoThread) {
		t.Fatalf("before owner replied: %v", err)
	}
	if _, _, ok, _ := s.AddVisitorReply("nope", "", "hi"); ok {
		t.Error("missing comment reported found")
	}
	s.AddReply(it.ID, "Faizan", "answer")
	if _, _, _, err := s.AddVisitorReply(it.ID, "", strings.Repeat("あ", MaxChars+1)); !errors.Is(err, ErrVisitorLong) {
		t.Errorf("long: %v", err)
	}
	for i := 0; i < ReplyLimit; i++ {
		r, st, ok, err := s.AddVisitorReply(it.ID, "Viv", "thanks")
		if !ok || err != nil || !r.Visitor || st.ReplyUsed != i+1 || st.Used != 1 {
			t.Fatalf("visitor reply %d: %v %v %+v", i, ok, err, st)
		}
	}
	// Posts quota is full, reply quota is full: each is reported on its own.
	if _, _, _, err := s.AddVisitorReply(it.ID, "", "again"); !errors.Is(err, ErrReplyQuota) {
		t.Errorf("over reply quota: %v", err)
	}
	if _, _, err := s.Add("", "post"); !errors.Is(err, ErrQuota) {
		t.Errorf("post quota: %v", err)
	}
	// Owner replies still work with the reply quota full.
	if _, ok, err := s.AddReply(it.ID, "Faizan", "more"); !ok || err != nil {
		t.Errorf("owner reply with quota full: %v %v", ok, err)
	}
	// Deleting doesn't refund; persists; resets at 00:00 UTC.
	reps := s.Status().Items[0].Replies
	s.DeleteReply(it.ID, reps[1].ID)
	s2, _ := Open(dir)
	s2.Now = func() time.Time { return now }
	if st := s2.Status(); st.ReplyUsed != ReplyLimit || st.ReplyRemaining != 0 || len(st.Items[0].Replies) != 3 {
		t.Fatalf("reopen: %+v", st)
	}
	now = now.Add(2 * time.Hour)
	if _, st, _, err := s2.AddVisitorReply(it.ID, "", "new day"); err != nil || st.ReplyRemaining != ReplyLimit-1 {
		t.Fatalf("next day: %v %+v", err, st)
	}
}
