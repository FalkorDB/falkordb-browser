/**
 * The browser role of a database connection, read from what its user may run now.
 *
 * Each probe is a command the server rejects before doing anything, so only the kind of
 * rejection matters: `NOPERM` means the user may not run it.
 */
import { ErrorReply } from "@redis/client";

type CommandConnection = { sendCommand: (args: string[]) => Promise<unknown> };
const ROLES = ["Read-Only", "Read-Write", "Admin"] as const;
export type ConnectionRole = typeof ROLES[number];

/** The lower of the two roles. */
export function lowerRole(a: ConnectionRole, b: ConnectionRole): ConnectionRole {
    return ROLES.indexOf(a) <= ROLES.indexOf(b) ? a : b;
}

/**
 * The server answered a probe in a way that shows neither role. The connection itself works,
 * so this is a temporary refusal, not a dead socket and not an invalid session.
 */
export class RoleUnknownError extends Error {
    constructor(reply: string) {
        super(`Could not determine the database user's role: ${reply}`);
    }
}

/** A server reply that proves nothing; a lost connection stays the error it is. */
const unclear = (error: unknown) => (error instanceof ErrorReply ? new RoleUnknownError(error.message) : error);

const isDenied = (error: unknown) => error instanceof ErrorReply && error.message.startsWith("NOPERM");

/**
 * An admin may change users. `ACL GETUSER` does not show that: it can be granted alone, for
 * example to a monitoring user. The rule is invalid and ACL SETUSER applies all of its rules
 * or none, so no user changes. Any other reply is no proof, so it is thrown, not taken as Admin.
 */
async function canManageUsers(connection: CommandConnection): Promise<boolean> {
    try {
        await connection.sendCommand(["ACL", "SETUSER", "default", "falkordb-browser-role-probe"]);
    } catch (error) {
        if (isDenied(error)) return false;
        if (error instanceof ErrorReply && error.message.includes("Error in ACL SETUSER modifier")) return true;
        throw unclear(error);
    }
    throw new RoleUnknownError("ACL SETUSER accepted an invalid rule");
}

/**
 * Without arguments, GRAPH.QUERY fails on its argument count when the user may run it. As
 * above, any other error is no proof and is thrown.
 */
async function canWrite(connection: CommandConnection): Promise<boolean> {
    try {
        await connection.sendCommand(["GRAPH.QUERY"]);
    } catch (error) {
        if (isDenied(error)) return false;
        if (error instanceof ErrorReply && error.message.includes("wrong number of arguments")) return true;
        throw unclear(error);
    }
    throw new RoleUnknownError("GRAPH.QUERY accepted a missing query");
}

export async function detectRole(connection: CommandConnection): Promise<ConnectionRole> {
    if (await canManageUsers(connection)) return "Admin";
    return await canWrite(connection) ? "Read-Write" : "Read-Only";
}

/**
 * The role to use for a request: the one stored at login or in the API token, or a lower one
 * if the user has been downgraded since. It is never raised, which takes a new login or token.
 * A user who still has the stored role causes no denied command, which would fill the ACL log.
 */
export async function confirmRole(connection: CommandConnection, stored: ConnectionRole): Promise<ConnectionRole> {
    if (stored === "Read-Only") return stored;
    if (stored === "Admin") return detectRole(connection);
    return await canWrite(connection) ? stored : "Read-Only";
}
