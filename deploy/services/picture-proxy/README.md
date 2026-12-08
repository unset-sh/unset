# Picture proxy

The picture proxy (`apps/api/src/picture-proxy.ts`, see `apps/api/README.md`) runs from the API image as its own
service. The edge routes `/_picture/` on web's origin to it, with cookies and credentials removed and a per-address
rate limit. It reaches three things: the image worker over mutual TLS on `images`, RustFS on `picture-cache`, and
the internet on `egress`, where the egress guard admits public addresses only.

## Files the owner places

| File                              | What                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------- |
| `picture-proxy-key`               | At least 32 random bytes as text. The API signs links with it; the proxy checks them. |
| `picture-proxy.crt`, `.key`       | The proxy's client certificate to the worker (clientAuth), from the CA it trusts.     |
| `picture-cache-writer-access-key` | The proxy's RustFS key to bucket `picture-cache`.                                     |
| `picture-cache-writer-secret-key` | Its secret.                                                                           |

`cache-account.sh` makes the RustFS service account from the two key files with `cache-writer-policy.json` (get and
put on `picture-cache/*`, nothing else). It runs once per deploy and keeps an existing key's secret.

## Not done yet

The bucket has no expiry rule, so kept pictures stay until removed. Only search pictures use the proxy today, and
those expire and are never stored, so the bucket stays empty until embeds use kept links.
