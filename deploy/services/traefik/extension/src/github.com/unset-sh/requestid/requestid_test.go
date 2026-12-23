package requestid

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"regexp"
	"strings"
	"testing"
)

var uuid = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

var logged bytes.Buffer

func serve(t *testing.T, errorPage bool, next http.HandlerFunc, sent string) (*httptest.ResponseRecorder, string) {
	t.Helper()
	logged.Reset()
	var seen string
	handler, err := New(context.Background(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = r.Header.Get(header)
		next(w, r)
	}), &Config{ErrorPage: errorPage}, "request-id")
	if err != nil {
		t.Fatal(err)
	}
	handler.(*requestID).log = &logged
	req := httptest.NewRequest(http.MethodGet, "https://staging.unset.sh/", nil)
	if sent != "" {
		req.Header.Set(header, sent)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec, seen
}

func TestReplacesAnyIdTheClientSent(t *testing.T) {
	sent := "0f8e2b9c-4d1a-4e6f-9a3b-7c5d1e2f3a4b"
	_, seen := serve(t, false, func(w http.ResponseWriter, _ *http.Request) {}, sent)
	if !uuid.MatchString(seen) || seen == sent {
		t.Fatalf("got %q", seen)
	}
	_, other := serve(t, false, func(w http.ResponseWriter, _ *http.Request) {}, "")
	if !uuid.MatchString(other) || other == seen {
		t.Fatalf("got %q after %q", other, seen)
	}
}

func TestAnErrorTheServiceSentPassesThrough(t *testing.T) {
	rec, _ := serve(t, true, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Security-Policy", "default-src 'self'")
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte("web's own page"))
	}, "")
	if rec.Code != 503 || rec.Body.String() != "web's own page" || logged.Len() != 0 {
		t.Fatalf("got %d %q", rec.Code, rec.Body.String())
	}
}

func TestAnErrorTheEdgeMadeShowsOnlyTheReference(t *testing.T) {
	rec, seen := serve(t, true, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte("Bad Gateway: dial tcp web:3000"))
	}, "")
	body := rec.Body.String()
	if rec.Code != 502 || !strings.Contains(body, "Reference <code>"+seen+"</code>") {
		t.Fatalf("got %d %q", rec.Code, body)
	}
	for _, leak := range []string{"web:3000", "dial", "Bad Gateway", "traefik", "Traefik"} {
		if strings.Contains(body, leak) {
			t.Fatalf("page shows %q", leak)
		}
	}
	if !strings.Contains(logged.String(), `"status":502,"reqId":"`+seen+`"`) {
		t.Fatalf("logged %q", logged.String())
	}
	if rec.Header().Get("Content-Type") != "text/html; charset=utf-8" {
		t.Fatalf("content type %q", rec.Header().Get("Content-Type"))
	}
}

func TestASuccessPassesThroughUntouched(t *testing.T) {
	rec, _ := serve(t, true, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("ok"))
	}, "")
	if rec.Code != 200 || rec.Body.String() != "ok" {
		t.Fatalf("got %d %q", rec.Code, rec.Body.String())
	}
}

// Go's proxy hands on early answers (100, 103) with WriteHeader before the real one, and only a real connection keeps
// the two apart, so this goes through both.
func TestAnEarlyAnswerDoesNotHideTheRealOne(t *testing.T) {
	for _, early := range []int{http.StatusContinue, http.StatusEarlyHints} {
		for _, final := range []int{http.StatusUnauthorized, http.StatusServiceUnavailable} {
			logged.Reset()
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(early)
				w.WriteHeader(final)
			}))
			target, err := url.Parse(upstream.URL)
			if err != nil {
				t.Fatal(err)
			}
			handler, err := New(context.Background(), httputil.NewSingleHostReverseProxy(target), &Config{ErrorPage: true}, "request-id")
			if err != nil {
				t.Fatal(err)
			}
			handler.(*requestID).log = &logged
			edge := httptest.NewServer(handler)
			res, err := http.Get(edge.URL)
			if err != nil {
				t.Fatal(err)
			}
			body, _ := io.ReadAll(res.Body)
			_ = res.Body.Close()
			edge.Close()
			upstream.Close()
			shown := strings.Contains(string(body), "Reference <code>") && logged.Len() != 0
			if res.StatusCode != final || shown != (final >= 500) {
				t.Errorf("%d then %d: got %d %q", early, final, res.StatusCode, body)
			}
		}
	}
}
