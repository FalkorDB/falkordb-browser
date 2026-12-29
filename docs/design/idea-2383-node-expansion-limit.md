# Independent node expansion limit

Status — Implemented in PR #2426; awaiting merge and not yet shipped.

Goal — Let users independently bound the rows fetched when they expand a node, protecting
large-graph views without changing ordinary Cypher query limits.

Problem today — node expansion uses a separate query without a browser-side row limit, even
when the ordinary browser query limit is set. A normal query replaces the displayed result,
while expansion merges more rows into the existing canvas.

Approaches — Reusing the ordinary query limit is simpler but not independently configurable.
A fixed expansion cap is also simple but gives users no control. The chosen approach is a
separate global browser setting beside the ordinary `Limit`.

Mechanism — Add a global `expansionLimit` preference, defaulting to 300 to match the current
ordinary query-limit default. Zero means infinity, consistent with the existing setting. Save
it in localStorage as `expansionLimit`. `ForceGraph` sends it as the `expansionLimit` parameter
to the existing node-expansion route, which bounds returned rows and reports completeness
conservatively around the server's `RESULTSET_SIZE` cap. A user-written Cypher `LIMIT` continues
to apply only to that user's query; the expansion limit applies to the separate generated
query. The server cap remains independent.

Tests — Unit-test the setting's load/save defaults and expansion-limit parsing, query building,
trimming, and completeness states. Route tests cover mocked cap readings and permissions. Canvas
E2E coverage configures the expansion limit independently, verifies below/at/above-limit
neighbor counts and the unlimited setting, and leaves the ordinary query limit unchanged.
The server matrix has a separate sequential CI-only check against its disposable service, covering
equal and lower server caps, unlimited server configuration, and both `GRAPH.QUERY` and
`GRAPH.RO_QUERY`; its result must be verified in CI. Keep the pure expansion module at 100% in
`npm run test:coverage`.

Risks and deferred — The server silently caps rows, so a cap at or below the requested expansion
limit can hide additional neighbors. The API reports unknown completeness when the cap is zero,
unavailable, or changes across the query. The UI warns on a returned extra row or known server cap,
but not on unknown completeness alone; consequently actual server truncation may go unnoticed.
An empty response still produces the no-neighbors message. A server cap of -1 is unlimited.
Keyless config reads cannot identify the query node in a cluster, so cluster completeness is
unknown unless the extra row proves truncation. If a connection lacks `GRAPH.CONFIG` permission,
the cap is unknown. For standalone connections, the cap reads use
the same connection and a change of connection makes completeness unknown. Two config reads
cannot detect a change that is reverted between them. A full adjacency count is
deferred because it traverses all relationships and defeats bounded expansion's performance
benefit.
