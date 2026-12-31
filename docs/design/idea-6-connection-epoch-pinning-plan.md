# Implementation Plan — Idea #6: stop stale graph results from applying after a connection / graph / query change

Goal: never let connection‑A (or graph‑A, or an older query's) results be **applied** to the UI, and
never let a superseded operation **auto‑create a ghost graph** on the wrong connection. Today only
`fetchCount` is safe; `runQuery`, `fetchInfo`, `handleFetchOptions`, the `selectGraph` dropdown
refresh, and the `GraphInfo` count fallback are not.

Closes the CodeRabbit thread on `app/providers.tsx:767` (PR #1934). **Behaviour bug fix, not
breaking.**

> Revised twice after rubber‑duck reviews. §10 traces every finding to the section that fixes it so a
> reviewer can confirm coverage.

---

## 0. Background — primitives that already exist

### Tab restoration during connection bootstrap

`useGraphTabs` in `app/providers.tsx` uses the active connection ID as its
connection key, falling back to the signed session's prefix connection ID only
while initial connection discovery has not supplied an active ID. Restoration
requires a non-null ID and a ready storage prefix. Once an active ID exists, it
must match the prefix ID; a pending connection switch cannot restore another
connection's tabs. Graph-list, timeout, and tutorial recovery readiness still
control when restoration may finish.

The delayed-discovery and create-dialog scenarios in `e2e/tests/graphTabs.spec.ts`
cover this bootstrap window as well as loss of readiness during restoration.
Overlapping discovery runs that pin the already-active connection preserve the
bootstrap marker and do not supersede its graph-list requests; session updates
are still validated. `lib/active-connection.test.ts` covers the pin decisions.

Every discovery pin that changes the id is recorded in `discoveryPinRef` until React commits it. The effects
of an earlier render can still run in that window; `isPinAwaitingCommit` stops them from writing
the old id back, which would bump the epoch and make a rejected sync skip its rollback.

`lib/utils.ts`
- `_activeConnectionId` — injected as `X-Connection-Id` by `securedFetch`, `uploadFileWithProgress`,
  `getSSEGraphResult`, `getMetaStats`, `getMemoryUsage`. A request **snapshots** it **synchronously
  when called** (`:273`, `:700`) — a single in‑flight request is *not* re‑routed. The bug is that a
  multi‑step op reads the *current* global again for each **follow‑up** and applies without re‑check.
- `_connectionEpoch` — bumped by `setActiveConnectionIdGlobal(id)` only when the id changes (A→B→A
  detected). Read via `getConnectionEpoch()`.

`providers.tsx`
- Syncs the global every render (`~966`). On a real switch, a **reset effect** (`~1483`) clears graph
  state and re‑fetches the list — but does **not** abort in‑flight ops, so a late op re‑applies.
- `fetchCount` (`~667`) is the correct template: capture `{connectionId, epoch}`, early‑return if
  superseded, pin the request, wrap `toast`/`setIndicator` in guards, re‑check epoch **and**
  `activeGraphNameRef` before writing.

---

## 1. Why one epoch (or one generation) is not enough

Stale applies happen at four independent granularities — they must be tracked **separately**, or a
guard for one wrongly discards a still‑valid other:

1. **Connection** switch A→B (bumps epoch).
2. **Graph** switch A→B on the *same* connection (epoch unchanged; selection stays enabled during a
   query — `selectGraph.tsx:209‑232`).
3. **Newer query** on the same graph (two queries resolve out of order).
4. **Newer list refresh** vs an older one (and a query must **not** invalidate a valid list refresh —
   they are unrelated).

Plus a **transition window**: `ConnectionManager.handleSelect` (`ConnectionManager.tsx:37‑45`) sets
the **global** id (bumps epoch) *before* `await updateSession`, and sets **React**
`activeConnectionId` (which triggers the reset) *after*. The same happens on **add** (`~124‑128`) and
**remove‑active** (`~84‑89`). An op started in that window captures B's epoch while the UI still names
A's graph → can query/auto‑create A's graph on B and survive the reset.

---

## 2. Mechanism — four ownership tokens + connection pin + a switch gate

All refs live in `providers.tsx`. **Capture at op start, re‑check before every write.**

| Ref | Bumped synchronously when… | Owns (guards) |
| --- | --- | --- |
| `contextGenRef` | connection switch **begins** (`beginConnectionSwitch`), reset effect runs, or the **active graph name changes** (via one `commitGraphName`) | every graph/panel/list apply — the "what the UI represents" guard |
| `querySeqRef` | each `runQuery` starts | the graph/panel apply **and** the count write for that query |
| `optionsSeqRef` | each list refresh starts (`handleFetchOptions`) | `setGraphNames` / `setGraphName` auto‑select |
| `loadingOwnerRef` | claimed by a query at start | who may clear `isQueryLoading` |

**Apply rule for a query:** apply only if `contextGenRef.current === ctx` **and**
`querySeqRef.current === seq` (both captured at start). **Apply rule for a list refresh:** apply only
if `contextGenRef.current === ctx` **and** `optionsSeqRef.current === oseq`. A query bumps only
`querySeq` (not `optionsSeq`), so it never discards a valid list refresh, and vice‑versa.

**Connection pin (routing):** still capture `connectionId` at start and pass it to **every** request
so calls hit the right backend before React settles; keep `epoch`‑based `guarded*` toast/indicator
wrappers, but the wrappers additionally check the **op's token** (`contextGen`+`querySeq`) so
same‑connection supersession also silences stale toasts.

**Switch gate (ticket‑based):** `beginConnectionSwitch(targetId): SwitchTicket | null` — **no‑op
returning `null` if `targetId === activeConnectionId`**; else create `{ id: ++switchTicketSeq, target }`,
store it as the latest in `switchingRef.current`, bump `contextGen`, and return it. Graph ops
(`runQuery`, dropdown refresh) **reject whenever `switchingRef.current !== null`** — the block
condition is simply "a switch ticket exists", **not** a global‑vs‑React id comparison (unreliable
because the render‑sync at `~966` can transiently restore the old global during `await updateSession`).
ConnectionManager owns the lifecycle:
- Mutate `setActiveConnectionIdGlobal` / React `setActiveConnectionId` / `localStorage` **only after a
  successful `updateSession`**, so a rejected switch leaves ids consistent.
- On success, `completeConnectionSwitch(ticket)`; the reset effect (driven by the React id change)
  clears `switchingRef` **iff it still holds this ticket** (latest‑wins for concurrent switches; a
  superseded older completion is ignored).
- On reject, `cancelConnectionSwitch(ticket)` clears it iff current and restores prior ids.
  **Remove‑active** is special: the old connection is already deleted, so on failure fall back to
  another remaining connection instead of restoring the deleted one.
Expose `beginConnectionSwitch` / `completeConnectionSwitch` / `cancelConnectionSwitch` via
`ConnectionContext`. **`bumpContextGen` also releases the spinner** (`loadingOwnerRef.current = null;
setIsQueryLoading(false)`), so a switch/graph‑change can't strand it; a new `runQuery` re‑claims.

---

## 3. Per‑function changes

### 3a. Central graph‑name commit — `commitGraphName(name)` (new)
> Shipped as `handleSetGraphName` in `app/providers.tsx`; `commitGraphName` below is the planned name.
> One intentional exception: the connection-reset effect calls `bumpContextGen()` itself and then
> `setGraphName("")` directly, because it also clears the graph, query and labels in one step.

Graph name is set at several sites that currently bypass `handleSetGraphName`:
`providers.tsx:1407`, `:1417`, `:1498` (reset), plus the new auto‑select. Route **all** through:
```ts
const commitGraphName = useCallback((name: string) => {
  if (name === activeGraphNameRef.current) return; // no change → no bump
  activeGraphNameRef.current = name;               // authoritative NOW (the ref otherwise only refreshes at render, ~633)
  bumpContextGen();                                // also releases spinner ownership (§2)
  setGraphName(name);
}, [/* stable setters/refs */]);
```
`handleSetGraphName` delegates to it, and **`runQuery` defaults `n` to `activeGraphNameRef.current`**
(not its stale render closure) so a same‑tick commit is seen. This makes graph‑change bumps
synchronous and single‑sourced.

### 3b. ConnectionManager — ticket lifecycle at all 3 switch sites
`handleSelect`, add‑auto‑switch (`~124‑128`), and remove‑active‑switch (`~84‑89`) call
`beginConnectionSwitch(target)` **first**; if it returns `null` (already active) they proceed
unchanged. Reorder each to: `await updateSession(...)` → **on success** set global/React/localStorage
ids + `completeConnectionSwitch(ticket)`; **on reject** `cancelConnectionSwitch(ticket)`
(remove‑active recovers to another remaining connection). The reset effect clears `switchingRef` only
if it still holds the completing ticket, so a superseded older switch can't reopen graph ops for the
wrong target.

### 3c. `fetchInfo(type, name, pin?)` (`~720`) — sole caller is `runQuery` (verified: only `:813`)
Accept the caller's pin; guard with the op token, not epoch‑only:
```ts
const cid = pin?.connectionId !== undefined ? pin.connectionId : getActiveConnectionIdGlobal();
const isCurrent = pin?.isCurrent ?? (() => getConnectionEpoch() === startEpoch);
const gToast = ((...a) => { if (isCurrent()) toast(...a); }) as typeof toast;
const gInd   = (i) => { if (isCurrent()) setIndicator(i); };
```
- property‑key branch: `getSSEGraphResult(url, gToast, gInd, { connectionId: cid })`; `if (!isCurrent()) return [];` after it.
- generic branch: `securedFetch(url, { method:"GET" }, gToast, gInd, cid)`; discard **after `await result.text()`** and after parse.
- `!== undefined` for the pin so an explicit `null` is honoured.

### 3d. `fetchMetaStats(name, options?)` (`~769`) — forward pin + guarded callbacks
`getMetaStats` already takes `{ signal, connectionId }`. Widen the wrapper to accept
`{ connectionId, isCurrent }` and build `gToast/gInd` from `isCurrent` before delegating.

### 3e. `fetchCount` (`~667`) — add an ownership predicate for the count write
`fetchCount` already pins connection/epoch, but two same‑graph queries share graph name **and** epoch,
so its count write can be overwritten out of order. Add optional `options.isCurrent?: () => boolean`;
when present, require `isCurrent()` (in addition to the existing graph/epoch checks) before
`setNodesCount/setEdgesCount`. Standalone/periodic callers omit it (unchanged).

### 3f. `runQuery` (`~777`) — capture all tokens, pin all requests, guard every apply site
1. **Reject** up front if a switch is in progress (§2 gate).
2. **Capture:** `const ctx = contextGenRef.current; const seq = bumpQuerySeq(); const cid = getActiveConnectionIdGlobal(); const epoch = getConnectionEpoch();` and
   `const isCurrent = () => contextGenRef.current === ctx && querySeqRef.current === seq;`
   Claim the spinner: `loadingOwnerRef.current = seq;`
3. **Pin** every request to `cid` and pass `isCurrent`:
   - SSE query: `getSSEGraphResult(url, gToast, gInd, { query: q, connectionId: cid })`.
   - `fetchMetaStats(n, { connectionId: cid, isCurrent })`.
   - `fetchInfo("(property key)", n, { connectionId: cid, isCurrent })`.
   - `getMemoryUsage(n, gToast, gInd, cid)`.
   - `/explain`: `securedFetch(url, { method:"GET" }, gToast, gInd, cid)`.
   - `Graph.create(...)` — pass `cid` so the `GraphInfo` count fallback is pinned (see §4).
   - `fetchCount(n, { connectionId: cid, epoch, isCurrent })`.
4. **Discard checks:** `if (!isCurrent()) return;` immediately after `Promise.all([...])`, after
   `/explain`, and again right **before** `setGraph(g)` (guards the whole success block:
   `setGraph`, `setGraphInfo`, `setData`, `fetchCount`, `setCurrentTab`, `setConnectionItem`, history
   writes, `setViewport`, `setGraphData`, `setSearch`, `setScrollPosition`, `handleCooldown`).
5. **Catch (`884‑901`):** wrap the whole body in `if (isCurrent()) { … }` — a superseded failure must
   not write diagnostics/`lastFailure`/history.
6. **`finally` (`903‑904`):** `if (isCurrent()) setUrlQueryText(newQuery.text);` and clear loading
   **only if this run owns it**: `if (loadingOwnerRef.current === seq) { loadingOwnerRef.current = null; setIsQueryLoading(false); }`.

### 3g. `fetchOptions` (`lib/utils.ts:1145`) — return data, stop mutating, add a pin
It currently calls **both** `setOptions` and `setSelectedValue` (single‑graph auto‑select). Refactor
to pure‑ish return so callers guard both:
```ts
export async function fetchOptions(toast, setIndicator, indicator, connectionId?: string | null):
  Promise<{ opts: string[]; autoSelect: string | null } | null> { … securedFetch(`/api/graph`, …, connectionId) …
  return { opts, autoSelect: opts.length === 1 ? formatName(opts[0]) : null }; }
```

### 3h. `handleFetchOptions(opts?)` (`~1370`) — non‑destructive refresh, guarded list + auto‑select
Do **not** blank the list on an ordinary refresh (that reintroduces the empty‑selector bug PR #1934
fixed in `selectGraph`). Only the **connection‑reset** path clears it; drive the spinner off a local
`loading` flag instead of `setGraphNames(undefined)`. The list is **connection‑scoped** (guard by
connection epoch + `optionsSeq`); the auto‑select is **graph‑scoped** (also guard by `contextGen`):
```ts
const oseq = (optionsSeqRef.current += 1); const ctx = contextGenRef.current;
const cid = getActiveConnectionIdGlobal(); const epoch = getConnectionEpoch();
const generation = getGraphListGeneration();          // a mutation in flight already published a correct list
const isCurrent = () => getConnectionEpoch() === epoch
  && getGraphListGeneration() === generation && optionsSeqRef.current === oseq;
if (options?.clear) setGraphNames(undefined);         // only the connection-reset fetch passes { clear: true }
const res = await fetchOptions(gToast, gInd, indicator, cid).catch((error: unknown) => {
  console.error("Failed to fetch graphs:", error);    // a rejection or non-JSON body is a failed refresh
  gToast({ title: "Error", description: "Failed to fetch graphs", variant: "destructive" });
  return null;
});
if (res) await refreshOffloadedGraphs(cid);           // settle offloaded stubs before publishing the list
if (!isCurrent()) return;
if (res) { setGraphNames(res.opts); setGraphNamesUnknown(false); } // on a failed refresh keep the last good list…
else if (options?.clear) { setGraphNames([]); setGraphNamesUnknown(true); } // …or mark a failed first list as unknown
setGraphNamesLoaded(true);
if (res?.autoSelect && contextGenRef.current === ctx && isCurrent()) handleSetGraphName(res.autoSelect);
```
`gToast`/`gInd` drop toasts and indicator changes once `isCurrent()` is false. A failed first list
publishes an empty list with `graphNamesUnknown` set: it settles readiness so the page unlocks, but
`graphNamesKnown` stays false until a list is actually fetched — by this refresh or by the selector's
(`markGraphNamesKnown`, which also covers an unchanged empty list). Optimistic edits (a created or
deleted graph) do not clear it, since they confirm only the names they touch. While it is set,
restoring a tab keeps its graph name and query without running the query, and the "stored tab names
a dropped graph" check does not clear the selection, so a later successful refresh validates the
saved graph instead of discarding it. It also holds the graph page's info, memory and count polls
for a graph not in the list: on a writable connection they run `GRAPH.QUERY`, which would re-create
a dropped graph, so they start only once a list confirms it.
Expose `handleFetchOptions` on `GraphContext` (move its declaration above the context memo). A
separate effect, ordered after the reset effect and keyed on `activeConnectionId`, `status` and
`handleFetchOptions`, calls `handleFetchOptions({ clear: !graphNamesPublishedRef.current })`, so an
offline/tutorial deferral retries through the callback's dependencies instead of a "fetched" flag.
`graphNamesPublishedRef` is written alongside every `setGraphNamesLoaded` call rather than mirrored
after commit: a re-run (e.g. a session `status` flip) landing between a refresh's publish and its commit
would otherwise clear the list it just published, leaving it loaded but unknown, so restored tabs would be
held and never run.
`setGraphNamesLoaded(true)` always runs for the current refresh (even when the fetch rejects), because
restored tabs and the editor wait on it.

The reset effect skips the **same‑connection bootstrap** (`null → A` where discovery confirmed the
session's existing connection, recorded in `sameConnectionBootstrapRef` with the epoch): the loaded list
and restored tabs are kept, and a later epoch bump invalidates the record. A still-current list request
started before that bootstrap is reused across session refreshes instead of being superseded by a duplicate;
if it is absent or loses ownership, the normal fetch runs. When discovery instead adopts a
different connection, `pinAndSync` bumps `contextGen` and supersedes in-flight graph lists
(`supersedeGraphLists`) first: `null → B` bumps no epoch, so a tab query restored, or a graph list read,
under the session's connection would otherwise commit into B's state.
Discovery shares one in-flight operation per session identity, including across temporary NextAuth
loading transitions and StrictMode effect cleanup. A session change invalidates its ownership before
its result can update the connection list, pin, indicator or synchronized flag. A repeated owned pin
avoids superseding graph-list reads only when its active ID, connection epoch and switch ticket still
match. It preserves the current bootstrap marker, including its absence after consumption; only the
original same-session bootstrap can create one. A new target or invalidated ownership retains the
original reset and invalidation behavior. A failed current pin is rolled back even if an older attempt
is pending, so a declined session update cannot leave the UI pinned to a different connection.
While a discovery pin awaits its React commit, `isPinAwaitingCommit` prevents an older render from
writing its previous ID over that pin.
An older attempt can restore the pin only after an unconfirmed newer failure, when its own session
update explicitly confirms acceptance and returns that ID, and only while its rollback, epoch,
switch ticket, authentication cycle and lack of a newer owner still match. A newer response carrying
an explicit rejection or a conflicting accepted ID prevents older attempts from restoring the pin.
Only a current or successfully recovered owner can mark discovery synchronized.
An unchanged same-ID response alone does not prove that the server accepted the update: a failed lookup
also retains the old ID. The JWT callback clears the previous result on each invocation, sets
`connectionUpdateAccepted` only for the current update, and confirms success only after validating
the session's connection record. The client checks that result on the update's own response as well
as the returned ID. An older server that does not return the result causes the client to fail closed;
mixed-version deployments can temporarily make connection selection unavailable.
Same-target retries following that rollback inherit the pending attempt's lineage, so repeated failed
retries do not strand an older success; a different target or superseding switch starts a new lineage.
Recovery advances the connection epoch and supersedes graph work started during the unpinned interval.
The framework-free `pinDiscoveryConnection` orchestrates these transitions; the provider supplies its
state refs, invalidation callbacks and session updater.
Before discovery pins its target, graph ownership is seeded from the existing signed session even
when the selected target differs, so already restored state cannot carry over to that target.
The provider also owns the shared connection list and the selection and mutation coordinators.
Identical in-flight selections share their update; a different update is rejected while one is
pending, rather than allowing session responses to race within the page. Discovery for a new
authentication cycle waits for any earlier session update to settle, then rechecks its ownership
before fetching the list. On pages with the Connections menu, reload guidance is shown both during
that wait and while a connection update remains pending, including a warning to save work. It also
appears inside the Add Connection dialog when that dialog is open.
This does not cancel the update or prevent NextAuth from applying the earlier response.
The connection menu is
disabled during discovery, selection and connection-list mutations. Add/remove completions check
their session owner before publishing, and removed connections are never restored after a failed
switch to a replacement. Graph state keeps its connection owner across a failed same-session bootstrap,
preserving an editor draft while unpinned; choosing a different connection clears that state. Removing
the active connection, or changing the authenticated identity, clears it even when the new pin is null.
The removal dialog warns the user to save or copy unsaved Cypher, closes after successful removal, and
does not release the switch gate while the replacement update is pending. A removed-owner graph-read
gate is established before unpinning, invalidates existing graph-list and offload probes, and
blocks new reads (including tutorial verification) and late publication until an explicit,
current-owner replacement is confirmed. While blocked it also holds graph tabs and creation
controls unavailable, including in tutorial mode. A rejected replacement leaves it blocked; an actual
authentication ownership change resets it. Ordinary failed same-session bootstrap recovery remains unchanged.
An unsuccessful discovery offers an explicit retry after the attempt settles. A connection list is complete only after a successful list response,
and completion is reset on authentication ownership change. Adding, selecting and removing menu
items are disabled while the list is incomplete; the confirmation rechecks the current list's
removal mode so an incomplete or changed list cannot trigger a full sign-out.
Graph-list publication and invalid-session responses also check the captured authentication identity
against the latest rendered session. A different-target bootstrap invalidates graph-read ownership;
same-session bootstrap does not. A late response for a removed or superseded connection cannot sign
out its replacement, while an invalid-session response for the current owner retains normal sign-out.
This check does not cancel a sign-out that was current when it started; NextAuth can still complete
that sign-out after the browser session changes.
The normal graph reset also clears canvas data and viewport. Switch gate slots belong to individual tickets, so a stale completion
cannot release another operation's slot.
Sign-out clears pending ownership and invalidates the discovery cycle. Session updates and their
ordering are unchanged; these local guards and the acceptance result do not order NextAuth's session
or cookie updates and do not prove a record remains usable after the lookup.
Restored tabs additionally wait for the saved query timeout (`lib/timeoutInitialization.ts`), keyed on the session's user and
connection details plus the storage prefix's connection, so a reload never re‑runs them with
`timeout=0`.

### 3i. `selectGraph.tsx` dropdown refresh (`:75‑77`, `:196‑203`) — the 2nd `fetchOptions` caller
The dropdown retains its own refresh, guarded by connection epoch, graph-list generation, request
sequence and the provider's removed-owner graph-read gate. The provider and tutorial verification
paths use the same gate, including checks before publishing late results.

---

## 4. Pin the `GraphInfo` count fallback (rubber‑duck #6 — TOCTOU)
`Graph.create` **yields** while building elements and then calls the unpinned fallback:
`providers.tsx:839` → `model.ts:825/855` (`createLabel`/`createRelationship`) → `model.ts:187/215` →
`model.ts:172` `getMetaStatsCount` → `getMetaStats(graphName, toast, setIndicator)` (no connection).
Because `Graph.create` uses the **supplied** `GraphInfo` instance unchanged (`model.ts:470‑476`),
passing `cid` only to `Graph.create` is insufficient — the pin must live **on the `GraphInfo`
instance** that `runQuery` builds at `providers.tsx:818`:
- `GraphInfo.create(propertyKeys, labels, rels, memory, toast, setIndicator, cid, isCurrent)` stores
  `connectionId` (+ a guarded toast/indicator) on the instance.
- `getMetaStatsCount` → `getMetaStats(graphName, gToast, gInd, undefined, { connectionId: this.connectionId })`.
- Preserve the pin through `GraphInfo.clone()` and `GraphInfo.empty()` so it is never lost.
`runQuery` thus builds `graphI` already pinned; `Graph.create(n, result, …, graphI)` needs no new arg.
Done **now** — the pre‑`Graph.create` guard alone can't close the mid‑creation window.

---

## 5. Testing

Provider callbacks aren't unit‑tested directly (repo convention: pure logic is extracted + e2e).

### 5a. Unit (`node:test`)
- `securedFetch` and new `fetchOptions` forward an explicit `connectionId` (string **and** `null`) and
  fall back to the global on `undefined`.
- If token helpers are extracted to a pure module: monotonic bump + supersede semantics, incl.
  independence of `querySeq` vs `optionsSeq`.

### 5b. E2E — deterministic races (`e2e/tests/connectionSwitchRace.spec.ts`, `@admin`, 2 connections)
Each asserts **(i)** no ghost graph on B via a **fresh `/api/graph` list request** (not the cached
selector) and **(ii)** the panel/graph reflect the current selection:
1. **Connection switch mid‑query** — delay A's SSE response (route the URL; it contains a literal
   `?query=`, use a **URL predicate**, not `%3Fquery=`), switch to B before it resolves.
2. **Graph switch mid‑query (same connection)** — delay a query on graph A, select graph B.
3. **Two out‑of‑order queries on the same graph** — the newer result wins; the older is dropped.
4. **Options‑refresh / query overlap** — a delayed list/auto‑select from A must not select on B, and a
   query must not blank the list.
5. **Stale failure** — delay‑then‑fail A's query, switch, assert no diagnostics/history/URL from A.
6. **Spinner release** — after a supersede‑without‑new‑run (e.g. graph cleared), `isQueryLoading` is
   released (no stuck spinner).
Use `urlPath()` for navigation asserts (repo e2e memory). Each new test must **fail on pre‑fix
`staging`** and pass after.

### 5c. Gate
`npm test`, `npm run lint`, `npm run test:coverage`, `npx tsc --noEmit`, full Playwright — the exact
commands CI runs — all green.

---

## 6. Docs + PR
Title: `fix(providers): guard graph ops by connection + generation to stop stale applies`. Body links
the thread (`providers.tsx:767`), the §1 races, and per‑function before/after. Comment each guard
pointing at `fetchCount`. No README change.

---

## 7. Risks & mitigations
| Risk | Mitigation |
| --- | --- |
| Over‑eager discard drops valid results. | Four **separate** tokens (§2); a query never invalidates a list refresh and vice‑versa; capture‑once per op. E2e "no switch → applies" path. |
| Stuck spinner. | `loadingOwnerRef`: claim on start, clear only by owner in `finally`, and explicitly release on context invalidation; **guard the other clear site `page.tsx:347`** by ownership. E2e #6. |
| `GraphInfo` fallback TOCTOU. | §4 threads `connectionId` into `GraphInfo`/`getMetaStatsCount` — done now. |
| Transition window / add / remove switches. | §2 `beginConnectionSwitch` at all 3 sites, synchronous, with failure cleanup + latest‑switch ownership. |
| Same‑connection graph/concurrent races. | `contextGen` (graph) + `querySeq` (newer query) + `isCurrent` in `fetchCount`/`fetchInfo`/`fetchMetaStats`. |
| Auto‑select / 2nd caller leaks. | §3g returns data; §3h guards both; §3i centralizes `selectGraph`. |
| Signature ripples. | New params optional; both `fetchOptions` callers updated here; `tsc`+lint verify. |
| Hard to prove. | The 6 deterministic Playwright races (§5b) are the acceptance criterion. |

---

## 8. Step‑by‑step task list
1. `lib/utils.ts`: `fetchOptions` returns `{opts, autoSelect}` + optional `connectionId`; unit‑test connection forwarding.
2. `app/api/graph/model.ts`: thread `connectionId` through `GraphInfo.create`/`getMetaStatsCount`/`Graph.create` (§4).
3. `providers.tsx`: add `contextGenRef`/`querySeqRef`/`optionsSeqRef`/`loadingOwnerRef` + bump helpers; `commitGraphName`; expose `beginConnectionSwitch` + `handleFetchOptions` on context.
4. `ConnectionManager.tsx`: call `beginConnectionSwitch` first at select/add/remove‑active, with failure cleanup.
5. `providers.tsx`: `fetchInfo` pin + token guards (post‑`text()` check, `!== undefined`).
6. `providers.tsx`: `fetchMetaStats` forward pin + guarded callbacks.
7. `providers.tsx`: `fetchCount` optional `isCurrent` before count writes.
8. `providers.tsx`: `runQuery` capture tokens; pin all; guard after `Promise.all`, after `/explain`, before `Graph.create`, before success apply, in catch, in `finally` (owner‑based loading release).
9. `providers.tsx`: `handleFetchOptions` guard list + auto‑select via `optionsSeq`+`contextGen`; route auto‑select through `commitGraphName` (shipped as `handleSetGraphName`).
10. `selectGraph.tsx`: use guarded `handleFetchOptions` for the dropdown refresh.
11. `e2e/tests/connectionSwitchRace.spec.ts`: the 6 races (must fail pre‑fix).
12. Full CI command set; iterate to green.

---

## 9. Effort / sequencing note
This is genuinely a **large, multi‑file concurrency change** (providers.tsx, lib/utils.ts,
model.ts/GraphInfo, ConnectionManager.tsx, selectGraph.tsx, new e2e). Suggested landing order behind
the tokens: (a) `commitGraphName` + tokens + `runQuery` guards, (b) `fetchInfo`/`fetchMetaStats`/
`fetchCount` pins, (c) `handleFetchOptions` + `selectGraph` + `fetchOptions`, (d) `GraphInfo` pin, (e)
switch gate, (f) e2e — each step green before the next.

---

## 10. Rubber‑duck findings addressed (traceability)
**Round 1** — auto‑select unguarded → §3g/§3h; 2nd `fetchOptions` caller → §3i; `runQuery`
catch/`finally` → §3f.5–6; guarded callbacks not threaded → §3c/§3d + guarded direct info toast;
epoch insufficient → §2 tokens; unpinned `GraphInfo` fallback → §4; transition window → §2 gate;
`??` vs `!== undefined` → §3c; post‑`text()` discard → §3c; `fetchInfo` sole caller is `runQuery` → §3c.
**Round 2** — pre‑create guard TOCTOU → §4 (pin now, not defer); single `opGen` couples ops → §2 four
separate tokens; `fetchCount` count write not generation‑guarded → §3e; graph‑name bumping not
centralized → §3a `commitGraphName` (covers `:915/:1407/:1417/:1498` + auto‑select); loading ownership →
`loadingOwnerRef` + `page.tsx:347` guard (§3f.6/§7); switch‑gate lifecycle (no‑op active, updateSession
reject, add/remove sites, latest ownership) → §3b; new tests (out‑of‑order, overlap, fallback, spinner)
→ §5b #3/#4/#6.
**Round 3** — switch gate must block on "ticket exists" (not global≠React, unreliable via `~966`
render‑sync) + mutate ids only after a successful `updateSession` + ticket `complete`/`cancel` API +
remove‑active recovery → §2/§3b; `handleFetchOptions` must **not** destructively blank the list (keep
last good list on refresh/error; only reset clears) → §3h; `GraphInfo` pin must bind onto the supplied
instance and survive `clone()`/`empty()` (passing `cid` to `Graph.create` alone is insufficient —
`model.ts:470‑476`) → §4; `commitGraphName` must set `activeGraphNameRef.current` synchronously and
`runQuery` read from it → §3a. Confirmed sound by the reviewer: `querySeq`/`optionsSeq` independence,
`isCurrent` in `fetchCount`, all `setGraphName` sites covered, single external loading clear, no
self‑invalidation in the normal flow, and the begin/reset double‑bump being harmless (equality tokens).

---

## 11. Open decisions for you
1. **Target branch** — `staging` (normal promotion) or `main` directly? Plan assumes **`staging`**.
2. **Abort on switch** — out of scope (the token guard already prevents stale *applies*), or also add
   `AbortController` to stop wasted work now? Plan assumes **out of scope** (follow‑up).
3. **Token extraction** — inline refs in `providers.tsx`, or a small pure `lib/opGuards.ts` for unit
   tests + reuse? Plan assumes **inline first**, extract only if it eases testing.
