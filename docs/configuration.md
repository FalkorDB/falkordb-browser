# Configuration and operations

How to run FalkorDB Browser in production: public URLs, authentication, sessions, token storage, preconfigured connections, CSV import storage and limits. Most environment variables are listed in [`.env.local.template`](../.env.local.template); a few, such as `API_TOKEN_FALKORDB_URL`, the `PAT_FALKORDB_*` variables and `NODE_EXTRA_CA_CERTS`, are documented only on this page. Kubernetes users set the same values through the [Helm chart](../helm/falkordb-browser/README.md).

FalkorDB Browser supports FalkorDB 4.x and 6.x, including Valkey-backed 6.x images and
Redis-backed `-redis` images.

## Authentication secret

> Note: the image ships no default `AUTH_SECRET`. If you do not supply one, a
> random secret is generated per container, which means every session is
> invalidated when the container is recreated. For anything long-lived, set your
> own: `-e AUTH_SECRET="$(openssl rand -hex 32)"`.
>
> Supplying one is mandatory, not merely advisable, when more than one container
> serves the same site: each generates its own signing key, so a session minted
> by one replica is rejected by every other. Give all replicas the same
> `AUTH_SECRET`.

## Public URL and reverse proxies

> Note: to run the application with a different URL, set the NEXTAUTH_URL environment variable.

```
docker run -p 3000:3000 -e "NEXTAUTH_URL=https://www.yoururl.com" -p 6379:6379 -it --rm falkordb/falkordb:latest
```

For reverse-proxy deployments using `NEXTAUTH_URL=auto`, set `TRUST_PROXY_HEADERS=true` only when the proxy strips or overwrites incoming `X-Forwarded-Host` and `X-Forwarded-Proto` headers.

## Trusted origins

Browser requests that send an `Origin` header are accepted only from a trusted
origin: the configured `AUTH_URL` / `NEXTAUTH_URL` origin (unless `auto`), any
origin listed in the comma-separated `ALLOWED_ORIGINS`, and, while
`ALLOWED_ORIGINS` is unset, the request's own origin (so `localhost`,
`127.0.0.1` and LAN addresses keep working). `Origin: null`, non-http(s) and
malformed origins are always rejected. Other cross-origin callers (including
other localhost ports) must be listed in `ALLOWED_ORIGINS`; this is a
caller-origin list, not an API-host allowlist. Behind a proxy that rewrites the
`Host` header, set `AUTH_URL` / `NEXTAUTH_URL` to the public URL, or use `auto`
with `TRUST_PROXY_HEADERS=true` as above. Cookie-authenticated `POST`, `PUT`,
`PATCH` and `DELETE` requests without an `Origin` header are accepted only from
the same origin (`Sec-Fetch-Site: same-origin`); scripts should authenticate
with a personal access token (`Authorization: Bearer …`) instead of a session
cookie. Origin-less API reads remain supported. Protected reads still require
authentication; public endpoints remain public. The allowlist is not a
trusted-host list or a replacement for authorization.

## TLS connections

For TLS connections, upload a CA certificate and, if required, a client certificate
and key on the login form. Opening any file chooser clears the previous error, and
selecting a new file replaces an earlier unfinished upload for that input. Log in
stays disabled while files are being read; turning TLS off (the checkbox or a `falkor://` URL) discards uploads.

## Login and sessions

URL login uses the authentication attempt itself to detect missing or invalid
credentials and reveal the credential fields when needed. Connection failures
show a separate error; no preliminary database probe is made. The former
`/api/validate-url` endpoint and its `URL_VALIDATION_ALLOWED_DATABASES` setting
have been removed. Normal login still accepts user-supplied database addresses,
so deployments should restrict outbound network access as appropriate.

`POST /api/auth/tokens/credentials` is reachable **without an application
session** (it exists so a CLI or external caller can exchange database
credentials for a token) and takes the destination host and port from the
request. On a public or shared deployment that is an SSRF/pivot surface: the
server will connect wherever the caller points it. Set `FALKORDB_ALLOWED_HOSTS`
to a comma-separated allowlist of `host` or `host:port` entries (an entry with
no port allows any port on that host) to restrict every connection the server
makes on a user's behalf — the credentials route, URL login and reconnect. A
destination that is not on the list is refused with the same error as an
unreachable host, so the response does not reveal which internal ports are open.
A malformed value (an invalid port, a missing host, or separators with no hosts)
fails closed: every connection is refused and the server log names the problem.
Leaving it **unset** keeps the current behaviour (any address), which suits
self-hosted and development use where the server is trusted to reach arbitrary
databases. When you also configure a [preconfigured connection](#start-already-connected-preconfigured-connection),
include its host in the allowlist.

Session connections must have an active stored connection record. Removing the
last connection requires a fresh login; old sessions without a connection ID
must also sign in again instead of reconnecting from cookie fields.
The compatibility session-migration endpoint only returns an existing usable
active connection; it never reconstructs missing records or opens a client to
the user's database. Reading the record may open a token-store database client.
The UI signs out when no stored connections remain.

Legacy browser-storage migration leaves connection-shaped keys untouched rather
than guessing ownership, including hostnames beginning with `chat-` or another
legacy prefix. Desktop secret regeneration atomically replaces the secrets file
inside an owner-only directory, flushing the temporary file before renaming it
and flushing the parent directory afterward on POSIX. Windows sharing failures
are retried a bounded number of times without a non-atomic fallback.
Ambiguous legacy graph keys that could belong to another connection are left
untouched rather than copied across scopes; this can require manual recovery.

## Users and roles

The browser derives a user's role from their database permissions:

| Role | Database permission |
| --- | --- |
| Admin | may run `ACL SETUSER` |
| Read-Write | may run `GRAPH.QUERY` |
| Read-Only | neither |

Being allowed to read ACLs (`ACL GETUSER`) does not make a user an Admin. The role is
stored at login, and in an API token when it is created. Every request confirms it with
the database, so a downgrade applies at once to open sessions and existing tokens, even
when it is made outside the browser. An upgrade needs a new login or a new token.

A downgrade does not revoke anything: if the user gets the permission back later, sessions
and tokens from before the downgrade have their old role again. To end them for good,
revoke the user's API tokens and have them sign out of every browser they are signed in
to; signing in again does not end an older session. Each saved connection
expires 24 hours after it was added; the session itself is renewed while it is in use.

If the database cannot be reached, is no longer in `FALKORDB_ALLOWED_HOSTS`, or gives an
unexpected answer to the permission check, a request on an existing session or with an API
token is refused with 503, and the session, its other connections and the token stay valid.
Credentials that the database rejects still end the session. Signing in or adding a
connection simply fails in all of these cases.

Replacing a user's role also clears existing ACL selectors, so selectors cannot
retain permissions outside the replacement role and key patterns.

## Token storage

File-backed token storage uses atomic publication (including the initial empty
snapshot), atomic replacements, and an exclusive
`<token-file>.lock` directory (the full configured token path with `.lock`
appended; by default `.data/api_tokens.json.lock`) to serialize
writers. A writer waits up to 10 seconds for the lock, then fails explicitly.
Each acquisition is published atomically together with its own uniquely named
holder record, and a writer only ever removes the lock instance it observed, so
a delayed writer or a recovering one never removes another writer's lock. A lock
at least 30 seconds old whose holder process is gone on the same host is
recovered automatically. A lock whose holder cannot be checked (held from
another host, or with a missing or malformed holder record) is recovered once it
is 5 minutes old, far longer than any write holds it; a holder record that
cannot be read (for example, permission denied) keeps the lock and fails the
write. If releasing the lock fails, the same process retries the release before
its next write. Stop **all** writers before removing a lock by hand. Use FalkorDB-backed
token storage for distributed deployments rather than sharing files across
machines.

`API_TOKEN_FALKORDB_URL` accepts `falkor://`, the legacy `falkordb://` alias,
`redis://`, and the TLS schemes `falkors://` / `rediss://`. Only database 0 is
supported; query strings and fragments are rejected. For a private/self-signed
token-database certificate, mount the issuing CA PEM and set
`NODE_EXTRA_CA_CERTS=/path/to/ca.pem` **before starting Node**. This extends trust
for the token store and other Node TLS connections without disabling certificate
or hostname verification.

Redis URL schemes default to port 6379; the FalkorDB URL aliases and legacy
`PAT_FALKORDB_*` fallback retain their existing port 6380 default.

**Keep the token store away from users.** Token records live in the graph named by
`PAT_FALKORDB_GRAPH_NAME` (default `token_management`). The browser hides that graph
from the graph list and answers 404 for it on every graph route. It cannot tell which
database a session uses, so the name is reserved on **every** connection: a user graph
with the same name elsewhere is hidden too (its data is untouched). Choose a name no
user graph has. Anyone with credentials for the database that holds it can still read or
change token records with another client (`redis-cli`, an SDK). Point
`API_TOKEN_FALKORDB_URL` at a FalkorDB users do not log in to, and keep it out of
`FALKORDB_ALLOWED_HOSTS`. When token storage is first used (the first login or API token
request), the browser logs a warning if users may connect to the token store: when
`FALKORDB_ALLOWED_HOSTS` is unset, or lists the token store's host and port.

## Start already connected (preconfigured connection)

For GitOps-style deployments the connection can be baked into the environment,
so the browser opens straight onto the graph list instead of the login form:

```bash
docker run -p 3000:3000 --rm \
  -e FALKORDB_CONNECTION_URL=falkor://default:password@falkordb:6379 \
  falkordb/falkordb-browser:latest
```

or with discrete fields instead of a URL:

```bash
docker run -p 3000:3000 --rm \
  -e FALKORDB_HOST=falkordb \
  -e FALKORDB_PORT=6379 \
  -e FALKORDB_USERNAME=default \
  -e FALKORDB_PASSWORD=password \
  falkordb/falkordb-browser:latest
```

| Variable | Description | Default |
| --- | --- | --- |
| `FALKORDB_CONNECTION_URL` | `falkor://`, `falkors://`, `redis://` or `rediss://` URL; the `s` variants imply TLS | `""` |
| `FALKORDB_HOST` | Hostname. Required unless the URL is set | `""` |
| `FALKORDB_PORT` | Port | `6379` |
| `FALKORDB_USERNAME` | Username | `default` |
| `FALKORDB_PASSWORD` | Password | `""` |
| `FALKORDB_TLS` | `true`/`false`; overrides the URL scheme | from the URL |
| `FALKORDB_CA` | Base64-encoded CA certificate | `""` |
| `FALKORDB_AUTO_CONNECT` | Sign in automatically on load. `false` only prefills the login form | `true` |

Notes:

- The discrete fields override the URL field by field. An **empty**
  `FALKORDB_PASSWORD` also overrides it, so omit the variable entirely to keep
  the password from `FALKORDB_CONNECTION_URL`.
- The URL carries a host, a port and credentials and nothing else. A database
  selector other than `/0`, or any query string, is rejected at startup rather
  than dropped — the browser only ever talks to database 0.
- The password never reaches the browser: the client only asks to log in with
  "the preconfigured connection" and the server substitutes the credentials.
- `FALKORDB_AUTO_CONNECT=false` is enforced server-side, not just in the UI: the
  server refuses to substitute the credentials at all, so the prefilled form
  needs a password the user knows.
- Signing out explicitly returns to the login form and stays there; only a
  reload after an expired session reconnects automatically.
- **Security:** with `FALKORDB_AUTO_CONNECT=true`, anyone who can reach the
  browser reaches the database with these credentials. Enable it only where the
  browser itself is access-controlled, and prefer a read-only FalkorDB user.
  The server logs a warning on first use when auto-connect is on with a
  password, and limits these sign-ins to `PRECONFIGURED_SIGN_IN_MAX_REQUESTS`
  per minute per client IP (default `10`, `0` disables).
- The client IP is read from `X-Forwarded-For`, `TRUSTED_PROXY_HOPS` entries
  from the right (default `1`, one reverse proxy), because the entries further
  left are whatever the client sent. Set it to the number of proxies that
  append to the header; a browser exposed with no proxy in front cannot tell a
  spoofed address from a real one.
- The limiter keeps its counts in memory, so the budget is per instance: with
  several replicas a client gets each budget once per replica.

The Helm chart exposes the same settings under `connection.*` — see
[Deploy to Kubernetes with Helm](../README.md#deploy-to-kubernetes-with-helm).

## Browser-only Docker image

If you run the browser separately from FalkorDB, use the browser image and set
the same CSV temp defaults used by compose:

```bash
docker run -p 3000:3000 --rm \
  -e CSV_STORAGE=local \
  -e CSV_LOCAL_TEMP_DIR=/var/lib/FalkorDB/import \
  -e CSV_LOCAL_LOAD_URI_MODE=file \
  -v falkordb-import:/var/lib/FalkorDB/import \
  falkordb/falkordb-browser:latest
```

When FalkorDB runs in a different container, mount the same `falkordb-import`
volume to `/var/lib/FalkorDB/import` there as well and configure
`IMPORT_FOLDER /var/lib/FalkorDB/import/` on the DB side.

## Nix package

`nix run` / `./result/bin/falkordb-browser` (see the [README](../README.md#nix-and-nixos))
reads the same environment variables as the image, plus two of its own:

| Variable | Default | Meaning |
| --- | --- | --- |
| `FALKORDB_BROWSER_STATE_DIR` | `$XDG_STATE_HOME/falkordb-browser`, else `~/.local/state/falkordb-browser` | Writable state, created `0700` (a relative path is resolved against the directory you start from): `api_tokens.json` (the `API_TOKEN_STORAGE_PATH` default), `import/` (the `CSV_LOCAL_TEMP_DIR` default), `secrets.env` and its `secrets.lock` |
| `FALKORDB_BROWSER_HOST` | `127.0.0.1` | Address to listen on. The image's `HOSTNAME` is not used, because shells often export it as the machine name |

As in the image, an empty `AUTH_SECRET`, `NEXTAUTH_SECRET` or `ENCRYPTION_KEY` counts as
unset, and a well-known placeholder secret stops the start. Unlike the image, a generated
`AUTH_SECRET` or `ENCRYPTION_KEY` is saved to `secrets.env` (`0600`) and reused, so sessions
and encrypted credentials survive a restart; an explicit environment value always wins.
Concurrent first starts sharing a state directory agree on one set of saved secrets.

The server runs with your umask, so local CSV uploads get its permissions. The default
`import/` sits inside the `0700` state directory. When you point `CSV_LOCAL_TEMP_DIR` at a
folder FalkorDB shares (`IMPORT_FOLDER`) under another user, limit who else can read uploads
with the folder's permissions and group, or a umask such as `027` with a group both share.

## CSV import storage

HTTP CSV header validation inspects and retains at most 8 KiB, then cancels the
response. A stream chunk and the underlying network transfer may exceed 8 KiB
when storage ignores Range. The optional precheck has a 10-second deadline.
If Next.js cannot fetch the URL, it logs an unavailable precheck and lets
FalkorDB perform the authoritative fetch: the URL may target a network reachable
only by the database. A successfully inspected empty/binary header still rejects
the import; database fetch/query failures remain explicit import errors.
File-URI imports remain validated during upload.

### Storage limits

Uploaded files wait on the server until they are imported. How much they may use is limited:

| Files | Limit | Default | Setting |
| --- | --- | --- | --- |
| CSV files | One file | 100 MB | `CSV_MAX_FILE_SIZE_MB` |
| CSV files, local storage | All files of one user | 1 GB | `CSV_MAX_USER_MB` |
| CSV files, local storage | All files of all users | 10 GB | `CSV_MAX_TOTAL_MB` |
| CSV files | Age of a file that was not imported | 30 minutes | `CSV_TEMP_TTL_SECONDS` |
| Cypher files | One file | 5 MB | not configurable |
| Cypher files | All files of one user | 100 MB | `UPLOAD_MAX_USER_MB` |
| Cypher files | All files of all users | 1 GB | `UPLOAD_MAX_TOTAL_MB` |
| Cypher files | Age of a file that was not imported | 1 hour | `UPLOAD_TEMP_TTL_SECONDS` |

- A user is a database username on one database host and port, however often they sign in.
- An upload over a user's limit is refused with `413`, and one over the total limit with `507`.
  An imported file no longer counts, nor does one that was deleted because of its age.
- The per-user CSV limit is never lower than `CSV_MAX_FILE_SIZE_MB`, and the total is never lower
  than the per-user limit.
- With local storage, each CSV upload first deletes the CSV files that are too old. Set
  `CSV_TEMP_TTL_SECONDS` above the time your longest import takes.
- With S3 or Vercel Blob, the browser uploads straight to the store, so the per-user and total
  limits do not apply, and old files are deleted only by the scheduled cleanup
  (`/api/csv-temp/cleanup`) or a lifecycle rule of the bucket.
- With several replicas, the Cypher file limits apply to each replica on its own. Replicas that
  share a CSV directory count each other's finished files, but uploads that run at the same
  moment on different replicas can exceed a limit by the size of those files.

### Use MinIO for CSV temp uploads (S3-compatible)

The CSV upload flow supports any S3-compatible backend, including MinIO. This
repo includes a local MinIO stack in [docker-compose.minio.yml](../docker-compose.minio.yml)
for exercising the **S3 storage provider** (streaming multipart upload + presigned
GET).

> **⚠️ `LOAD CSV` needs HTTPS.** FalkorDB fetches the CSV itself and only accepts
> `https://` or `file://` URIs — plain `http://` is rejected ("Unsupported URI").
> A plain‑http MinIO endpoint (`http://localhost:9000`) works for the browser→store
> upload, but the presigned URL handed to FalkorDB is `http://…`, so the import
> fails fast with a clear error. For a full end‑to‑end `LOAD CSV`, either:
> - point at an **HTTPS‑reachable** object store — real **S3 / Cloudflare R2**, or
>   MinIO behind a TLS proxy (set `S3_ENDPOINT=https://…`), or
> - use the **local** backend for local dev — `CSV_STORAGE=local` with
>   `CSV_LOCAL_LOAD_URI_MODE=file` and a shared `IMPORT_FOLDER` (see [Browser-only Docker image](#browser-only-docker-image)); no
>   HTTPS needed.

1. Choose a password, start MinIO and create the private CSV temp bucket:

  ```bash
  echo "MINIO_ROOT_PASSWORD=$(openssl rand -hex 16)" >> .env   # not committed
  docker compose -f docker-compose.minio.yml up -d
  ```

2. Set these values in `.env.local` (the endpoint is how the **browser server**
   reaches MinIO; for `LOAD CSV` to succeed it must resolve to an HTTPS URL the
   **database** can reach):

  ```env
  CSV_STORAGE=s3
  S3_ACCESS_KEY_ID=minioadmin
  S3_SECRET_ACCESS_KEY=<MINIO_ROOT_PASSWORD from .env>
  S3_REGION=us-east-1
  S3_BUCKET=falkordb-csv-temp
  S3_ENDPOINT=https://minio.example.com   # must be HTTPS-reachable by FalkorDB
  S3_FORCE_PATH_STYLE=true
  S3_KEY_PREFIX=csv-temp/
  S3_URL_EXPIRES_IN=3600
  ```

3. Restart the browser server and upload CSV from Manage Graph -> Upload Data.

Notes:
- Keep the bucket private (default in the init container).
- Signed URLs are generated automatically for LOAD CSV and must be HTTPS-reachable by FalkorDB.
- For local non-TLS MinIO (`http://localhost:9000`), prefer `CSV_STORAGE=local` with `CSV_LOCAL_LOAD_URI_MODE=file`.
- MinIO console is available at `http://localhost:9001` (user `minioadmin`, password from `.env`).
- The stack is for development on one machine. Its ports are bound to `127.0.0.1`; the TLS ports 443, 444 and 9443 are also bound to the Docker gateway, where a database container fetches the CSV files. Another machine on the same network can reach the gateway if it adds a route to it, so choose a strong password. The browser uses the gateway address for downloads when `S3_READ_URL_AUTO_DOCKER_GATEWAY=true`. If the gateway is not `172.17.0.1`, set `S3_READ_URL_DOCKER_GATEWAY` in `.env`, and for the browser too.
- If the stack fails with `cannot assign requested address`, the gateway address is not on this machine, as can happen with Docker Desktop. Set `S3_READ_URL_DOCKER_GATEWAY=127.0.0.1` in `.env` only, not for the browser; the ports are then bound to `127.0.0.1` alone.

## Limits

| Limit | Default | When exceeded | Setting |
| --- | --- | --- | --- |
| Size of a Cypher query request | 10 MB | `413` | not configurable |
| Size of any other API request, such as a chat message, a property value or a UDF library | 1 MB | `413` | not configurable |
| Size of a "Fix with AI" or "Optimize" request | 64 KB | `413` | not configurable |
| API requests from one address to one group of routes, per minute | 200 | `429` | `RATE_LIMIT_MAX_REQUESTS` (`0` turns it off) |
| Sign-ins with the preconfigured connection from one address, per minute | 10 | `429` | `PRECONFIGURED_SIGN_IN_MAX_REQUESTS` (`0` turns it off) |

The query limit covers the whole request body, so a query with many quotes or line breaks reaches
it a little earlier. A query sent in the URL (`GET`) is limited to about 16 KB by the web server,
which answers `431`. To import more data than fits in one query, use `LOAD CSV` or split the query.
File uploads have their own limits: 100 MB for a CSV file (`CSV_MAX_FILE_SIZE_MB`; with S3 or R2
storage the file goes straight to the bucket) and 5 MB for a Cypher file.

## Query execution

Aborting a graph-query request stops its SSE output, but does not cancel an
already-running database query: the current driver has no per-query cancellation
API. Existing query timeouts still apply; shared database connections are not
closed to cancel an individual request.

Query-stream infrastructure failures return a generic server-error message;
raw backend details remain in server logs. Query/input errors retain their
actionable messages.

Schema-discovery placement limits, timeouts, and limit-reached UI behavior are
tracked separately in [#2228](https://github.com/FalkorDB/falkordb-browser/issues/2228);
no schema limit or sampling change is introduced here.
