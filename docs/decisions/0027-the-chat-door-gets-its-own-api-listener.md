# 0027. The chat door gets its own API listener

Status: proposed. Date: 2026-12-22.

## Context

Web and the chat door call the API over mutual TLS with certificates from one CA. The API checks that a certificate comes
from that CA, not whose it is. Bun 1.5.0 has no documented way to read the caller's certificate in `Bun.serve`, and on a
real connection neither the request nor the server object carried it.

So one certificate opens every route, and what stands behind it is all that protects them. With the door's certificate
and nothing else, a caller can today:

- read what any visitor of the site can read: public profiles, their pictures, the public directory and communities;
- do what any visitor can do: start a sign-in, which only the member's own PDS can finish, or send a visitor's report.
  It reaches these without web's own rate limits;
- read the API's health and its OpenAPI description, which web does not pass on.

It gets nothing private. Routes for members ask for a session, and the door's own ask for an envelope signed by the
door's key. `apps/api/src/app-tests/door-certificate.test.ts` calls every route that way. The gap matters when something
else fails too: a stolen session token could be used through the door, and a stolen door key through web.

## Decision

We will give the API a second listener for the chat door, with its own CA.

- The door's listener serves `/chat-door/*` and nothing else. The first listener no longer serves those routes.
- Each listener mounts only its own caller's routes, and a test lists them for both.
- Each listener trusts one CA, so the TLS handshake proves who calls. No header or certificate name is trusted.
- Tests over real TLS show both refusals: the first listener turns the door's certificate away, and the door's listener
  turns web's away.
- Sessions and signed envelopes stay as they are. This is a second lock, not a replacement.
- Outside dev and test the API does not start when the door's port is set without its CA, or when both CAs are the same.

## Exceptions

Dev and test use plain HTTP on loopback, as now. A new caller of the API gets its own listener and CA, or a record that
says why not.

## Consequences

- A route opened by mistake on one listener stays closed to the other caller.
- There is one more CA to keep, one more port on the internal network and one more certificate date to watch.
- The door changes only in its settings: a new `API_URL` and a new certificate.

The rollout needs a person with access to the secrets, in this order:

1. Make the door's CA and a new `door.crt` from it, with client-auth usage.
2. Give the API the CA file and the new port, and deploy it. Until step 4 both listeners serve `/chat-door/*`.
3. Give the door its new certificate and `API_URL`, recreate it, and check a chat sign-in.
4. Take `/chat-door/*` off the first listener. From then on the old door certificate opens web's routes only.
5. Replace web's CA as well, as the staging guide describes for a new CA. This is what ends the old door certificate:
   the first listener trusts its CA until then.

The change is unfinished until step 5 is done and the shared CA is retired. Until then the old door certificate still
opens web's routes.

Going back before step 4 is the door's old settings. Afterwards the API has to be deployed again too.

## Alternatives considered

- **One listener on `node:https`, which can read the certificate's name.** It works in Bun 1.5.0 and needs no new
  secrets. It would put another HTTP server under every route, with streaming, shutdown and speed to prove again, and
  every route would depend on a check in our code instead of on the handshake.
- **A proxy in front that passes the caller's name in a header.** One more service, and a header that must never arrive
  from anywhere else.
- **Leave it.** Nothing private is open today, but every new route would rest on one lock.

## Revisit when

`Bun.serve` offers the client's certificate to a request.

## Sources

- Bun 1.5.0, `bun-types/docs/runtime/http/tls.mdx`, "Client certificates (mTLS)"; `bun-types/serve.d.ts`, `Server`.
- Bun 1.5.0, `bun-types/docs/runtime/nodejs-compat.mdx`, `node:https`.
