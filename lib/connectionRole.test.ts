import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ErrorReply } from "@redis/client";
import { confirmRole, detectRole, lowerRole, RoleUnknownError, type ConnectionRole } from "./connectionRole.ts";

const DENIED = new ErrorReply("NOPERM User u has no permissions to run this command");
const REJECTED: Record<string, Error> = {
    ACL: new ErrorReply("ERR Error in ACL SETUSER modifier 'falkordb-browser-role-probe': Syntax error"),
    "GRAPH.QUERY": new ErrorReply("ERR wrong number of arguments for 'graph.query' command"),
};

/** A connection whose user may run what `role` may, unless `replies` says otherwise. */
function connectionOf(role: ConnectionRole, replies: Record<string, Error | null> = {}) {
    const allowed = { Admin: ["ACL", "GRAPH.QUERY"], "Read-Write": ["GRAPH.QUERY"], "Read-Only": [] as string[] }[role];
    const commands: string[] = [];
    let denials = 0;
    return {
        commands,
        denials: () => denials,
        async sendCommand([name]: string[]) {
            commands.push(name);
            const reply = name in replies ? replies[name] : allowed.includes(name) ? REJECTED[name] : DENIED;
            if (reply === DENIED) denials += 1;
            if (reply) throw reply;
            return "OK";
        },
    };
}

const ROLES: ConnectionRole[] = ["Read-Only", "Read-Write", "Admin"];

describe("detectRole", () => {
    it("reads each role from what the user may run", async () => {
        for (const role of ROLES) assert.equal(await detectRole(connectionOf(role)), role);
    });

    it("does not take an unclear reply to the admin probe as Admin", async () => {
        for (const reply of [new ErrorReply("ERR unknown command 'ACL'"), null]) {
            await assert.rejects(detectRole(connectionOf("Admin", { ACL: reply })), RoleUnknownError);
        }
    });

    it("does not take an unclear reply to the write probe as write access", async () => {
        for (const reply of [new ErrorReply("ERR unknown command 'GRAPH.QUERY'"), null]) {
            await assert.rejects(detectRole(connectionOf("Read-Write", { "GRAPH.QUERY": reply })), RoleUnknownError);
            await assert.rejects(confirmRole(connectionOf("Read-Write", { "GRAPH.QUERY": reply }), "Read-Write"), RoleUnknownError);
        }
    });

    it("passes on a lost connection as it is, so the caller can reconnect", async () => {
        const lost = new Error("Socket closed unexpectedly");
        await assert.rejects(detectRole(connectionOf("Admin", { ACL: lost })), lost);
        await assert.rejects(detectRole(connectionOf("Read-Write", { "GRAPH.QUERY": lost })), lost);
    });
});

describe("lowerRole", () => {
    it("returns the lower role in either order", () => {
        for (const [i, a] of ROLES.entries()) {
            for (const [j, b] of ROLES.entries()) assert.equal(lowerRole(a, b), ROLES[Math.min(i, j)], `${a}, ${b}`);
        }
    });
});

describe("confirmRole", () => {
    it("lowers a stored role to the live one and never raises it", async () => {
        for (const [storedRank, stored] of ROLES.entries()) {
            for (const [liveRank, live] of ROLES.entries()) {
                assert.equal(await confirmRole(connectionOf(live), stored), ROLES[Math.min(storedRank, liveRank)], `${stored} -> ${live}`);
            }
        }
    });

    it("sends at most one command, and none that is denied, while the role is unchanged", async () => {
        for (const role of ROLES) {
            const connection = connectionOf(role);
            await confirmRole(connection, role);
            assert.equal(connection.commands.length, role === "Read-Only" ? 0 : 1, role);
            assert.equal(connection.denials(), 0, role);
        }
    });
});
