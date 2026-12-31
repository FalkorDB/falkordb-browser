# Password reauthentication after self password changes

> Implementation complete in PR #2337. The follow-up in PR #2418 rejects an unchanged password and
> reports the result to the tab that changed it.

## Goal

After a user changes their own FalkorDB password, require a fresh sign-in while preserving the saved endpoint and TLS configuration. The user enters the new password; secrets must not be copied into URLs or browser-readable connection state.

## Problem today

The password change invalidates the password in the saved connection. A normal sign-out would also lose the endpoint and any uploaded TLS configuration, while an ACL persistence error cannot establish whether the file was already replaced.

## Mechanism

The self-password PATCH route rejects the literal `"undefined"` password sentinel. Before updating the ACL, it checks the database's current password verifiers and rejects a password already accepted by the user; if those verifiers cannot be read, it rejects the edit without changing the user. It reports the ACL SAVE result as `saved` on success, `failed` on a database error reply, or `unknown` when no result can be confirmed. It deletes the old credential record and closes the cached client after the change. The UI reports a failed save without claiming the password is only in memory.

If the database connection fails during the password update and the outcome is unknown, the route reports that the password may or may not have changed. It does not report success or initiate sign-out; if the user later needs to sign in, they can try the new password and then the old one.

For reauthentication, the route stores the active connection's TLS material in a five-minute server-side handoff record and returns only its opaque reference in an HttpOnly cookie. The login URL carries only endpoint fields. Credentials authorization applies the handoff only on an exact host, port, username, and TLS match, and consumes it only after successful authentication; failed sign-in retains it for retry.

Newly supplied TLS files take precedence over the handoff: a CA can be replaced independently, while the client certificate and key must be supplied together. If neither member of the pair is supplied, the saved pair is reused.

Password-change notices live in one-time `sessionStorage`, not query parameters. If automatic sign-out fails, a validated local `/login` target preserves the endpoint for manual logout or deferred session invalidation. An in-memory copy retains the target when session storage is unavailable, until confirmed sign-out or a page reload. Sign-out confirmation compares the callback path and query, then navigates to the local target so a differing configured auth origin does not cause a false failure.

The Users page captures the active connection before the PATCH (`captureActiveConnection` in `lib/connection-ownership.ts`, the connection id + epoch check from `idea-6-connection-epoch-pinning-plan.md`). If the connection was switched before the response arrives, the page does not store notices, update rows, sign out, or navigate: sign-out ends the whole session, including the connection switched to. It warns that the old connection was closed and discards session invalidations deferred during the PATCH, since those came from the closed connection; a genuine invalidation of the active connection recurs on its next request.

If the connection was instead cleared once before the successful response arrived, as can happen when a shared session signs out, the initiating tab reports the result and any ACL SAVE warning. It can also hand the confirmed result to its login page in memory, labelled with the ID of the session that made the change. The client can briefly keep reporting that session after it was signed out, so the login page holds the result until the tab is signed out and discards it if a different session ID appears. The login page displays the notice independently of prefilling, including while auto-connect is pending. It prefills only once signed out, before the user interacts with the form or another sign-in starts, and without overriding explicit login parameters, including ones that reach the URL after the prefill. This never signs out or navigates a newer session. Retry remains available if an earlier auto-connect attempt failed; it hides the form while connecting, and keeps the prefill for the form shown if it fails again.

## Approaches

- **Server-side handoff with an HttpOnly reference cookie (chosen):** reuses stored TLS material without exposing it to the browser or URL.
- **Ask the user to upload TLS material again:** simpler, but loses the existing connection setup and can block reauthentication when the files are unavailable.

## Tests

Unit tests cover password validation, ACL result classification, endpoint matching, handoff consumption, notice storage, and callback URL handling. Playwright covers the password-change flow, ACL persistence through a dedicated ACL-file fixture on port 6381, retry behavior, stale-client closure, manual logout, and a PATCH answered after a connection switch. The fixture restores and persists its passwordless default user in cleanup.

## Risks and deferred

- A database error reply reports the ACL SAVE command as `failed`; connection and other unclassified errors remain `unknown`.
- Expired handoff records remain unusable after five minutes and are cleaned up opportunistically; no background scheduler is added.
- Passwords, TLS data, and handoff references must remain out of URLs and JavaScript-visible state.
