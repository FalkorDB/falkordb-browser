// Role detection against a real FalkorDB, whose replies to the probes it depends on. Gated
// like the other smoke tests: skipped unless FALKORDB_SMOKE=1, and then a failure to connect
// fails. The connecting user must be an admin, e.g. the default user.

import { test } from "node:test";
import assert from "node:assert/strict";
import { FalkorDB } from "falkordb";
import { confirmRole, detectRole } from "./connectionRole.ts";
import { ROLE, getRoleWithKeys } from "../app/api/user/model.ts";

const ENABLED = process.env.FALKORDB_SMOKE === "1";
const URL = process.env.FALKORDB_URL ?? "redis://localhost:6379";

test(
    "roles follow the live ACL, and probing changes no user",
    { skip: ENABLED ? false : "set FALKORDB_SMOKE=1 (and run a FalkorDB) to enable" },
    async () => {
        const db = await FalkorDB.connect({ url: URL });
        const admin = await db.connection;
        const user = `smoke_role_${Date.now()}`;
        const password = `pw_${Date.now()}`;
        const setRole = (role: string, ...extra: string[]) =>
            admin.sendCommand(["ACL", "SETUSER", user, "reset", `>${password}`, ...getRoleWithKeys(ROLE.get(role)!), ...extra]);
        let userDb: FalkorDB | undefined;
        try {
            await setRole("Admin");
            const url = new globalThis.URL(URL);
            url.username = user;
            url.password = password;
            userDb = await FalkorDB.connect({ url: url.toString() });
            const connection = await userDb.connection;

            for (const role of ["Admin", "Read-Write", "Read-Only"]) {
                await setRole(role);
                // Only the probed user and this one: other smoke tests change their own users meanwhile.
                const acls = () => Promise.all(["default", user].map((name) => admin.sendCommand(["ACL", "GETUSER", name])));
                const before = await acls();
                assert.equal(await detectRole(connection), role);
                assert.equal(await confirmRole(connection, "Admin"), role);
                assert.deepEqual(await acls(), before);
            }

            // Reading ACLs is not administering them.
            await setRole("Read-Write", "+acl|getuser");
            assert.equal(await detectRole(connection), "Read-Write");
        } finally {
            await userDb?.close();
            await admin.sendCommand(["ACL", "DELUSER", user]);
            await db.close();
        }
    }
);
