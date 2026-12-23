# Password reauthentication after self password changes

> The existing handoff is implemented in PR #2337. The follow-up design below is proposed and not yet implemented.

## Goal

After a user changes their own FalkorDB password, require a fresh sign-in while preserving the saved endpoint and TLS configuration. The user enters the new password; secrets must not be copied into URLs or browser-readable connection state.

## Problem today

The password change invalidates the password in the saved connection. A normal sign-out would also lose the endpoint and any uploaded TLS configuration, while an ACL persistence error cannot establish whether the file was already replaced.

## Mechanism

The self-password PATCH route rejects the literal `"undefined"` password sentinel, updates the ACL, and reports persistence as `saved`, `failed`, or `unknown`. It deletes the old credential record and closes the cached client after the change. A database error reply reports `failed`; a lost reply reports `unknown`, since persistence may have completed.

If `ACL SETUSER` returns a database error, the route reports failure and removes the handoff. If the reply is lost, the route keeps the handoff, invalidates the old connection, and returns HTTP 202 with `passwordChangeStatus: "unknown"` without attempting `ACL SAVE`. The user is told the password may or may not have changed and to try the new password followed by the old one.

If a password-change response arrives after connection ownership changes, the client retains the new session and reports the old connection's confirmed or unknown outcome instead of signing out the new connection. The stale response cannot update the new connection's user list or status indicator.

If automatic sign-out fails and another tab later ends the session, only the initiating tab's in-memory redirect may restore its reauthentication target. A popup can inherit session storage from its opener, so inherited storage alone must not trigger this redirect.

On logout, outstanding password-change invalidation deferrals and their cross-tab markers are retired. A late release from the previous session cannot discard or unblock a newer session's invalidation.

For reauthentication, the route stores the active connection's TLS material in a five-minute server-side handoff record and returns only its opaque reference in an HttpOnly cookie. Credentials authorization applies the handoff only on an exact host, port, username, and TLS match, and consumes it only after successful authentication; failed sign-in retains it for retry.

Newly supplied TLS files take precedence over the handoff: a CA can be replaced independently, while the client certificate and key must be supplied together. If neither member of the pair is supplied, the saved pair is reused.

Password-change notices live in one-time `sessionStorage`, not query parameters. If session storage is blocked, a short-lived, same-site cookie carries only the non-secret ACL persistence status. If neither mechanism works, the user sees the warning before manually signing out. The editing tab retains a validated login target only in memory for automatic or manual sign-out and deferred invalidation; the login form consumes it after client navigation without exposing endpoint details in the browser URL or copyable storage. Any legacy stored target is removed when a new one is set, with cleanup failures logged. Reloading loses this prefill. Sign-out confirmation compares the callback path and query so a differing configured auth origin does not cause a false failure.

## Approaches

- **Server-side handoff with an HttpOnly reference cookie (chosen):** reuses stored TLS material without exposing it to the browser or URL.
- **Ask the user to upload TLS material again:** simpler, but loses the existing connection setup and can block reauthentication when the files are unavailable.

## Tests

Unit tests cover password validation, ACL result classification, endpoint matching, handoff consumption, notice storage, and callback URL handling. Playwright covers the password-change flow, ACL persistence through a dedicated ACL-file fixture on port 6381, retry behavior, stale-client closure, and manual logout. The fixture restores and persists its passwordless default user in cleanup.

## Risks and deferred

- A database error reply for ACL SAVE is reported as `failed`; transport and client errors are `unknown` because the server may have completed the operation. An error reply does not guarantee that no disk state changed.
- If the entire browser-facing PATCH response is lost, its handoff cookie cannot reach the browser; this case requires a separate pre-mutation handoff.
- Expired handoff records remain unusable after five minutes. FalkorDB token storage's
  opportunistic cleanup marks active expired records inactive; it retains records and
  encrypted TLS keys, including those already inactive. No background scheduler is added.
- Passwords, TLS data, and handoff references must remain out of URLs and JavaScript-visible state.

## Proposed follow-up: connection preservation and lost responses

The follow-up must retain other session connections, recover from a lost password-change
response, and allow secure retry after a successful login response is lost. It must not
reconnect the changed credentials automatically or expose TLS private keys to the browser.

### Approaches

- **Bounded, server-side recovery (proposed):** prepare the opaque handoff before the
  mutation, retain encrypted TLS data through a bounded retry window, and delete it after
  authenticated acknowledgment. Preserve the existing session and leave the affected
  connection selected but offline until the user chooses to reconnect. This retains the
  user's connection setup but requires atomic state transitions and careful handling of
  concurrent attempts.
- **Immediate consumption and manual recovery:** keep the existing one-use handoff and
  require users to re-upload TLS files after a lost response. This is simpler but does not
  meet the requested recovery behavior.
- **Return TLS material to the browser:** would make retries easier, but exposes private
  keys and is not acceptable.

### Proposed mechanism

1. Before a self-password mutation, the browser requests a server-side handoff bound to
   the active session and connection. The server verifies ownership, saves encrypted TLS
   material, and sets an opaque HttpOnly cookie. The browser confirms preparation before
   sending the PATCH. A missing, expired, mismatched, or unconfirmed handoff must prevent
   that UI-initiated password mutation, not silently lose recovery. Existing direct PATCH
   callers remain compatible without preparation: their connection may stop working and
   they must sign in again, without the Browser's automatic lost-response recovery. The
   Browser uses preparation internally; a direct-API recovery workflow is out of scope.
   The self-password response must clearly say reauthentication is required, while
   updates to another user retain the normal update message.
2. The PATCH verifies that the prepared handoff belongs to the session, active connection,
   and requested endpoint. It records an unknown outcome when the database reply is lost.
   If the browser loses the PATCH response, it also reports an unknown outcome and retains
   recovery: users try the new password and, if necessary, the old one.
3. Do not call full NextAuth sign-out, which deletes all session connections. Leave the
   affected connection selected but offline, and offer a reconnect action in a toast
   without automatically navigating, switching connections, or reconnecting. The user
   enters the new password in a prefilled reconnect form; saved TLS material is used only
   while its handoff is valid. Other connections remain available for the user to select.
   Stale operations, invalidation polling, storage failures, and duplicate affected
   credentials must not sign out the session or discard unrelated credentials; surface
   a recoverable warning on failure.
4. The Browser's reconnect flow may reuse the handoff only after checking its session
   ownership, exact endpoint and expiry, and validating the database password. Explicit
   TLS uploads and opt-outs retain precedence. A failed authentication must not consume
   the handoff. This internal flow is not a new supported direct-API recovery workflow.
5. On login or Add Connection, keep the encrypted handoff for a short, bounded recovery
   period after successful database authentication. A browser acknowledgment from the
   authenticated resulting session and exact successfully authenticated connection attempt
   scrubs the handoff and clears its cookie. Failed
   authentication, a lost response, duplicate callbacks, delayed acknowledgment, concurrent
   attempts, expiration, and abandoned sessions need explicit atomic transitions and
   rollback; an old attempt must not acknowledge or delete a newer attempt's handoff.
   The implementation must prevent an unbounded number of provisional sessions, require
   the actual database password for each attempt, and fail closed on storage errors.
   Retain a bounded, non-secret acknowledgment tombstone so a lost acknowledgment response
   can be retried without allowing an older attempt to clear a newer handoff.
6. Implement and test the same claim, retry, acknowledgment, and cleanup invariants in
   both file and FalkorDB token storage. The exact transactional boundary, retry limit,
   lease duration, provisional-session cleanup, and fencing protocol must be resolved
   before implementation; do not assume a fetch followed by an update is atomic. File
   storage coordinates only processes sharing the same file and lock; distributed replicas
   need the FalkorDB backend rather than independent local files.

### Validation

Use deterministic unit and storage concurrency tests plus browser tests for single and
multiple connections, lost PATCH and login responses, simultaneous attempts, delayed
acknowledgments, stale switches, failure rollback, and expiry. Exercise real mTLS with
replacement and opt-out behavior. Update Swagger and the user documentation for any
changed API and user-visible behavior. Run the relevant tests, coverage, lint, type-check,
and build before considering the follow-up ready.
