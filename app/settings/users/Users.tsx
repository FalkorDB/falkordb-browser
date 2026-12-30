"use client";

import { useEffect, useState, useContext, useCallback } from "react";
import { signOut, useSession } from "next-auth/react";
import { CreateUser, User, type UpdateUserResponse } from "@/app/api/user/model";
import { deferSessionInvalidationSignOut, prepareArg, securedFetch, Row, ToastFn } from "@/lib/utils";
import captureActiveConnection, { captureClearedConnection } from "@/lib/connection-ownership";
import {
    getPasswordChangePersistenceWarning,
    getPasswordChangeSignOutTarget,
    PASSWORD_CHANGE_RECOVERY_EVENT,
    queuePasswordChangeRecovery,
    writePasswordChangeLogoutTarget,
    writePasswordChangeNotice,
} from "@/lib/password-change-notice";
import TableComponent from "@/app/components/TableComponent";
import { useToast } from "@/components/ui/use-toast";
import { IndicatorContext, ConnectionContext } from "@/app/components/provider";
import DeleteUser from "./DeleteUser";
import AddUser from "./AddUser";
import EditUser from "./EditUser";

const ROLES = [
    "Admin",
    "Read-Write",
    "Read-Only"
];

// Shows the details of a current database connection 
export default function Users() {

    const [users, setUsers] = useState<User[]>([]);
    const [rows, setRows] = useState<Row[]>([]);
    const { toast } = useToast();
    const { setIndicator } = useContext(IndicatorContext);
    const { activeConnectionId } = useContext(ConnectionContext);
    const { data: session } = useSession();

    useEffect(() => {
        (async () => {
            // Use plain fetch with no X-Connection-Id header.
            // The server resolves the correct connection via session.activeConnectionId
            // from the JWT (updated by every handleSelect call).
            const result = await fetch("/api/user", { method: 'GET' });
            if (!result.ok) return;
            const data = await result.json();
            setUsers(data.result.map((user: User) => ({ ...user, selected: false })));
            setRows(data.result.map(({ username, role, keys }: { username: string, role: string, keys: string[] }): Row => ({
                name: username,
                cells: [{
                    value: username,
                    type: "readonly"
                }, {
                    value: role,
                    type: "readonly",
                }, {
                    value: keys.join(", ") || "*",
                    type: "readonly"
                }],
                checked: false,
            })));
        })();
    }, [activeConnectionId]);

    const handleSaveUsers = useCallback(async () => {
        // Use a no-op toast so securedFetch does NOT show a generic red error
        // when aclSave() fails (e.g. FalkorDB not configured with an ACL file).
        // We show a single, informative warning toast below instead.
        const silent: ToastFn = () => {};
        const response = await securedFetch('/api/user/save', {
            method: 'POST',
        }, silent, setIndicator);

        if (!response.ok) {
            toast({
                title: "Users not persisted",
                description: <p>Users are active in memory but could not be saved to disk. <a href="https://docs.falkordb.com/operations/durability/acl-persistence.html" target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-1">Learn More</a></p>,
                variant: "warning",
            });
        }
    }, [toast, setIndicator]);

    const handleAddUser = async ({ username, password, role }: CreateUser, keys: string[]) => {
        const response = await securedFetch('/api/user/', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ username, password, role, keys })
        }, toast, setIndicator);

        if (response.ok) {
            toast({
                title: "Success",
                description: "User added successfully",
            });
            setUsers(prev => [...prev, { username, role, keys, selected: false }]);
            setRows(prev => [...prev, {
                name: username,
                cells: [{
                    value: username,
                    type: "readonly"
                }, {
                    value: role,
                    type: "readonly",
                }, {
                    value: keys.join(", ") || "*",
                    type: "readonly"
                }],
                checked: false,
            }] as Row[]);
            await handleSaveUsers();
        }

        return response.ok;
    };

    const handleEditUser = async (username: string, role: string, keys: string[], password?: string) => {
        // The PATCH runs on the connection active now. The drawer can be closed and
        // the connection switched before it answers; signing out then would end the
        // whole session, including the connection the user switched to.
        const isSameConnection = captureActiveConnection();
        const wasConnectionCleared = captureClearedConnection();
        const sessionId = session?.user?.id;
        const releaseInvalidationDeferral = password ? deferSessionInvalidationSignOut() : undefined;
        let discardDeferredInvalidation = false;
        try {
            const result = await securedFetch(`api/user/${prepareArg(username)}`, {
                method: 'PATCH',
                body: JSON.stringify({ role, keys, password })
            }, toast, setIndicator);

            if (result.ok) {
                const response = await result.json() as UpdateUserResponse;
                if (response.requiresReauthentication) {
                    const { host, port, username: loginUsername, tls } = response.reauthenticationConnection;
                    const persistenceWarning = getPasswordChangePersistenceWarning(response.aclSaveStatus);
                    if (!isSameConnection()) {
                        // The server already closed the old connection, so invalidations deferred
                        // meanwhile are its own and must not sign out the active one; a genuine
                        // invalidation of the active connection recurs on its next request.
                        discardDeferredInvalidation = true;
                        if (wasConnectionCleared()) {
                            queuePasswordChangeRecovery({
                                connection: { host, port, username: loginUsername, tls },
                                aclSaveStatus: response.aclSaveStatus,
                            }, sessionId, wasConnectionCleared);
                            window.dispatchEvent(new Event(PASSWORD_CHANGE_RECOVERY_EVENT));
                            toast({
                                title: "Password changed",
                                description: `Your password for ${loginUsername}@${host}:${port} was changed.${persistenceWarning ? ` ${persistenceWarning}` : ""}`,
                                variant: persistenceWarning ? "warning" : "default",
                            });
                            return true;
                        }
                        toast({
                            title: "Password changed",
                            description: `Your password for ${loginUsername}@${host}:${port} changed after you switched connections, so that connection was closed. Add it again with the new password to keep using it.${persistenceWarning ? ` ${persistenceWarning}` : ""}`,
                            variant: "warning",
                        });
                        return true;
                    }
                    const updatedKeys = keys.length ? keys : ["*"];
                    setUsers(prev => prev.map(u => u.username === username ? { ...u, role, keys: updatedKeys } : u));
                    setRows(prev => prev.map((row): Row => row.cells[0].value === username
                        ? { ...row, cells: [row.cells[0], { ...row.cells[1], value: role }, { ...row.cells[2], value: updatedKeys.join(", ") }] }
                        : row));
                    try {
                        writePasswordChangeNotice(window.sessionStorage, response.aclSaveStatus);
                    } catch (error) {
                        console.error("Failed to store password-change notice:", error);
                    }
                    const params = new URLSearchParams({
                        host, port: String(port), username: loginUsername, tls: String(tls),
                        signedOut: "true",
                    });
                    const callbackUrl = `/login?${params}`;
                    try {
                        const signOutResponse = await signOut({ redirect: false, redirectTo: callbackUrl });
                        const signOutTarget = getPasswordChangeSignOutTarget(
                            signOutResponse?.url,
                            callbackUrl,
                            window.location.href,
                        );
                        if (!signOutTarget) {
                            throw new Error("The sign-out endpoint did not confirm the requested redirect");
                        }
                        window.location.assign(signOutTarget);
                        discardDeferredInvalidation = true;
                    } catch {
                        writePasswordChangeLogoutTarget(undefined, callbackUrl);
                        try {
                            writePasswordChangeLogoutTarget(window.sessionStorage, callbackUrl);
                        } catch (error) {
                            console.error("Failed to preserve the password reauthentication redirect:", error);
                        }
                        toast({
                            title: "Password changed",
                            description: `Your password changed, but automatic sign-out failed. Sign out manually, then sign in with your new password.${persistenceWarning ? ` ${persistenceWarning}` : ""}`,
                            variant: "warning",
                        });
                    }
                    return true;
                }

                setUsers(prev => prev.map(u => u.username === username ? { ...u, role, keys: keys || ["*"] } : u));
                setRows(prev => prev.map((row): Row => row.cells[0].value === username ? { ...row, cells: [row.cells[0], { ...row.cells[1], value: role }, { ...row.cells[2], value: keys.join(", ") || "*" }] } : row));
                toast({
                    title: "Success",
                    description: `${username} updated successfully`,
                });
                await handleSaveUsers();
            }

            return result.ok;
        } finally {
            releaseInvalidationDeferral?.(discardDeferredInvalidation);
        }
    };

    const checkedRows = rows.filter(row => row.checked);
    const selectedUser = checkedRows.length === 1 ? users.find(u => u.username === checkedRows[0].cells[0].value) : null;
    const selectedUserData = selectedUser ? {
        username: selectedUser.username,
        role: selectedUser.role,
        keys: selectedUser.keys || ["*"],
    } : null;

    return (
        <div className="w-full h-full flex flex-col gap-4">
            <div className="flex flex-col gap-1">
                <div className="flex items-center gap-3">
                    <h2 className="text-xl font-semibold text-foreground">Users</h2>
                    <span className="text-xs px-2 py-0.5 rounded-full bg-secondary text-muted-foreground">
                        {users.length} {users.length === 1 ? "user" : "users"}
                    </span>
                </div>
                <p className="text-sm text-muted-foreground">
                    Manage users, roles, and key/graph permissions for this database.
                </p>
            </div>
            <div className="flex-1 min-h-0 rounded-lg border border-border bg-background p-4">
                <TableComponent
                    label="Users"
                    entityName="User"
                    headers={["Name", "Role", "Key / Graph Permissions"]}
                    rows={rows}
                    setRows={setRows}
                    itemHeight={40}
                >
                    <div className="flex flex-row-reverse gap-2 mobile:flex-wrap mobile:justify-end">
                        <AddUser onAddUser={handleAddUser} />
                        <EditUser
                            username={selectedUserData?.username || ""}
                            role={selectedUserData?.role || ""}
                            keys={selectedUserData?.keys || ["*"]}
                            onEditUser={handleEditUser}
                            disabled={!selectedUserData || selectedUserData.username === "default"}
                        />
                        <DeleteUser users={rows.filter(row => row.checked && row.cells[0].value !== "default").map(row => users.find(user => user.username === row.cells[0].value)!)} setUsers={setUsers} setRows={setRows} onSave={handleSaveUsers} />
                    </div>
                </TableComponent>
            </div>
        </div >
    );
}