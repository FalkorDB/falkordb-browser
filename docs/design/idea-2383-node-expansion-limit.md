# Independent node expansion limit

Goal — Let users independently bound the rows fetched when they expand a node, protecting
large-graph views without changing ordinary Cypher query limits.

Problem today — `ForceGraph` uses the ordinary browser query limit for its separate expansion
request. That couples two operations with different effects: a normal query replaces the
displayed result, while expansion merges more rows into the existing canvas.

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
trimming, and completeness states. Extend the Canvas page object and E2E coverage to configure
the expansion limit independently, verify below/at/above-limit neighbor counts and the unlimited
setting, and leave the ordinary query limit unchanged. In an isolated FalkorDB container, verify
the app/driver response for server caps above, equal to, and below the expansion limit, including
both `GRAPH.QUERY` and `GRAPH.RO_QUERY`, plus zero. Keep the pure expansion module at 100% in
`npm run test:coverage`.

Risks and deferred — The server silently caps rows, so a cap at or below the requested expansion
limit can hide additional neighbors. Use conservative completeness metadata and warn rather than
claiming completeness when the cap is reached, zero, unavailable, or changes across the query.
Keyless config reads cannot identify the query node in a cluster, so cluster completeness is
unknown unless the extra row proves truncation. For standalone connections, the cap reads use
the same connection and a change of connection makes completeness unknown. Two config reads
cannot detect a change that is reverted between them. A full adjacency count is
deferred because it traverses all relationships and defeats bounded expansion's performance
benefit.
