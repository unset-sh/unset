package requestid

import (
	"context"
	"crypto/rand"
	"fmt"
	"io"
	"net/http"
	"os"
	"time"
)

const header = "X-Request-Id"

type Config struct {
	ErrorPage bool `json:"errorPage,omitempty"`
}

func CreateConfig() *Config {
	return &Config{}
}

type requestID struct {
	next      http.Handler
	errorPage bool
	log       io.Writer
}

func New(_ context.Context, next http.Handler, config *Config, _ string) (http.Handler, error) {
	return &requestID{next: next, errorPage: config.ErrorPage, log: os.Stdout}, nil
}

func newID() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16]), nil
}

func (m *requestID) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	id, err := newID()
	if err != nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	req.Header.Set(header, id)
	if !m.errorPage {
		m.next.ServeHTTP(w, req)
		return
	}
	m.next.ServeHTTP(&pageWriter{ResponseWriter: w, id: id, log: m.log}, req)
}

type pageWriter struct {
	http.ResponseWriter
	id       string
	log      io.Writer
	decided  bool
	replaced bool
}

func (p *pageWriter) WriteHeader(code int) {
	if p.decided {
		return
	}
	// An early answer (100, 103): the real one follows. 101 is final, as the connection changes protocol.
	if code >= 100 && code < 200 && code != http.StatusSwitchingProtocols {
		p.ResponseWriter.WriteHeader(code)
		return
	}
	p.decided = true
	if code < 500 || p.Header().Get("Content-Security-Policy") != "" {
		p.ResponseWriter.WriteHeader(code)
		return
	}
	p.replaced = true
	_, _ = fmt.Fprintf(p.log, "{\"ts\":%q,\"level\":\"warn\",\"svc\":\"edge\",\"event\":\"http.unanswered\",\"status\":%d,\"reqId\":%q}\n",
		time.Now().UTC().Format(time.RFC3339Nano), code, p.id)
	h := p.Header()
	for name := range h {
		delete(h, name)
	}
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Robots-Tag", "noindex")
	h.Set("Retry-After", "30")
	p.ResponseWriter.WriteHeader(code)
	_, _ = p.ResponseWriter.Write([]byte(page(p.id)))
}

func (p *pageWriter) Write(body []byte) (int, error) {
	if !p.decided {
		p.WriteHeader(http.StatusOK)
	}
	if p.replaced {
		return len(body), nil
	}
	return p.ResponseWriter.Write(body)
}

func (p *pageWriter) Flush() {
	if p.replaced {
		return
	}
	if f, ok := p.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func page(id string) string {
	return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark light" />
    <meta name="robots" content="noindex" />
    <title>Unset is not answering right now</title>
    <style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem;line-height:1.5}</style>
  </head>
  <body>
    <main>
      <h1>Unset is not answering right now</h1>
      <p>Try again in a moment.</p>
      <p>Reference <code>` + id + `</code></p>
    </main>
  </body>
</html>
`
}
