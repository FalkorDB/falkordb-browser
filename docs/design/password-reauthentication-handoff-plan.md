# Password reauthentication after self password changes

> Implementation complete in PR #2337.

## Goal

After a user changes their own FalkorDB password, require a fresh sign-in while preserving the saved endpoint and TLS configuration. The user enters the new password; secrets must not be copied into URLs or browser-readable connection state.

## Problem today

The password change invalidates the password in the saved connection. A normal sign-out would also lose the endpoint and any uploaded TLS configuration, while an ACL persistence error cannot establish whether the file was already replaced.

## Mechanism

The self-password PATCH route rejects the literal `"undefined"` password sentinel, updates the ACL, and reports the ACL SAVE result as `saved` on success, `failed` on a database error reply, or `unknown` when no result can be confirmed. It deletes the old credential record and closes the cached client after the change. The UI reports a failed save without claiming the password is only in memory.

For reauthentication, the route stores the active connection's TLS material in a five-minute server-side handoff record and returns only its opaque reference in an HttpOnly cookie. Credentials authorization applies the handoff only on an exact host, port, username, and TLS match, and consumes it only after successful authentication; failed sign-in retains it for retry.

Newly supplied TLS files take precedence over the handoff: a CA can be replaced independently, while the client certificate and key must be supplied together. If neither member of the pair is supplied, the saved pair is reused.

Password-change notices live in one-time `sessionStorage`, not query parameters. Before automatic sign-out, the editing tab keeps a validated `/login` target only in memory. Manual logout, deferred session invalidation, and the unauthenticated route guard preserve it until the login page consumes it. After sign-out, client navigation opens `/login?signedOut=true`; the editing tab fills the form from memory, not from its URL or copyable storage. Other tabs do not receive the prefill or its notice. Reloading or leaving the login page clears the prefill, and a reload before manual logout loses it too. Sign-out confirmation compares the callback path and query while accepting a differing configured auth origin.

The Users page captures the active connection before the PATCH (`captureActiveConnection` in `lib/connection-ownership.ts`, the connection id + epoch check from `idea-6-connection-epoch-pinning-plan.md`). If the connection was switched before the response arrives, the page does not store notices, update rows, sign out, or navigate: sign-out ends the whole session, including the connection switched to. It warns that the old connection was closed and discards deferred invalidations belonging to the old connection, while retaining a queued invalidation belonging to the current connection.

The capture also covers a connection that is still being established: a page that has not yet published its connection ID globally uses the session's active connection ID, and an unchanged epoch with no ID published yet still counts as the same connection.

The server deletes the session's credential before the PATCH response arrives, so any tab's request in that window is answered `401 SESSION_INVALID`. The initiating tab defers its own invalidation sign-out; a discard (connection switched) clears a matching invalidation already queued under an overlapping deferral. Other tabs share the session cookie but not that memory, and their bare sign-out would be broadcast to the initiating tab before it can sign out to its prefilled login. So while a PATCH is pending, the tab records it in `localStorage` (`lib/pending-password-change.ts`: one expiring key per change, two minutes so a closed or crashed tab cannot hold sign-out indefinitely). Independent keys avoid concurrent changes overwriting each other. Automatic invalidation paths, including empty connection discovery and AI flows, use the same sign-out coordinator. Before signing out, a tab with no local deferral checks for a pending change from another tab; if one exists, it holds the sign-out until a `storage` event shows a marker changed or the latest expiry passes, then re-checks. `securedFetch` captures the request's connection and epoch to suppress a stale response after a switch. Without readable `localStorage`, tabs sign out immediately as before.

During discovery, an unpinned request can belong to the JWT's connection before the selected connection is known. Selecting a different connection supersedes those unpinned invalidations, while selecting the JWT's own connection preserves them. This generation also distinguishes queued invalidations from overlapping password-change deferrals.

On an authenticated-to-unauthenticated transition, the provider supersedes graph work and clears live graph results, query state, selection, and in-memory tab snapshots before another session can use them. Connection-scoped stored tabs remain available to their owner; the separate in-memory reauthentication target remains available to the login page.

## Approaches

- **Server-side handoff with an HttpOnly reference cookie (chosen):** reuses stored TLS material without exposing it to the browser or URL.
- **Ask the user to upload TLS material again:** simpler, but loses the existing connection setup and can block reauthentication when the files are unavailable.

## Tests

Unit tests cover password validation, ACL result classification, endpoint matching, handoff consumption, notice storage, callback URL handling, and overlapping cross-tab markers. Playwright covers the password-change flow, ACL persistence through a dedicated ACL-file fixture on port 6381, retry behavior, stale-client closure, manual logout, a PATCH answered after a connection switch, another tab's invalid session held until the initiating tab signs out, discovery invalidations for same and replacement connections, and clearing graph results before a different user's login. It also checks preservation of the editing tab's prefilled login. The fixture restores and persists its passwordless default user in cleanup.

## Risks and deferred

- A database error reply reports the ACL SAVE command as `failed`; connection and other unclassified errors remain `unknown`.
- Expired handoff records remain unusable after five minutes and are cleaned up opportunistically; no background scheduler is added.
- Passwords, TLS data, and handoff references must remain out of URLs and JavaScript-visible state.
