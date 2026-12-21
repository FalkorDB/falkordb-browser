# Upgrading / breaking changes

This release hardens query and token handling. Check these before upgrading:

- **`GET /api/graph/{graph}` always runs read-only.** Send writes (`CREATE`,
  `MERGE`, …) with `POST /api/graph/{graph}` and a JSON body
  (`{"query": "…"}`).
- **Profiling moved to `POST /api/graph/{graph}/profile` with a JSON body.**
  `GET` returns 405, a non-JSON body 415, and read-only users get 403.
- **Admins list and revoke only the tokens of their own FalkorDB host:port.**
  Manage tokens issued for another endpoint by signing in to that endpoint.
- **`API_TOKEN_FALKORDB_URL` is parsed strictly.** `redis://` / `rediss://`
  URLs without a port use 6379; an invalid URL, a database other than 0, a query
  string or a fragment now throws instead of falling back to `PAT_FALKORDB_*`.
  Since every session is validated against token storage, fix the value before
  upgrading or logins fail.
- **Cookie-authenticated scripts must send a trusted `Origin`** for unsafe
  methods (see [Trusted origins](configuration.md#trusted-origins)). Use a personal access token
  (`Authorization: Bearer …`) for scripts instead.
- **Sessions need their stored connection record.** With file token storage (the
  default when neither `API_TOKEN_FALKORDB_URL` nor `PAT_FALKORDB_HOST` is set), a
  non-persistent `API_TOKEN_STORAGE_PATH` (e.g. `docker run` without a volume or Helm
  without `persistence.enabled`) makes users log in again after every restart. Sessions created before connection IDs existed
  must log in once.
- **Tutorial graph locks require permissions or a configured coordinator.**
  Existing Read-Write users cannot run tutorial graph operations until an
  administrator configures the lock account or appropriate ACL permissions.
  Renewal also requires `PEXPIRE XX`; without it, active samples can expire
  after 30 minutes. See [Tutorial graph locking](configuration.md#tutorial-graph-locking).

## FalkorDB 4.x to 6.x

FalkorDB 6.2.0+ uses the Rust graph engine and Valkey-based images by default. The browser
supports both 4.x and 6.x server lines, and its connections and stored browser state need
no change when the server is upgraded. The server's own data is a separate matter: 6.x
changes the RDB encoding, so follow FalkorDB's 6.2.0 release and upgrade notes before
starting a 6.x image on an existing 4.x data volume or restoring 4.x backups.
