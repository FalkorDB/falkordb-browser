"use client";

import { useCallback, useContext, useState } from "react";
import { signOut, useSession } from "next-auth/react";
import { Check, ChevronDown, LogOut, Plus } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useToast } from "@/components/ui/use-toast";
import { securedFetch, type ToastFn } from "@/lib/utils";

import { ConnectionContext, IndicatorContext, SessionConnection } from "./provider";
import Button from "./ui/Button";
import LoginForm, { LoginFormCredentials } from "../login/LoginForm";
import { connectionResponseError } from "@/lib/login-errors";
import { Tooltip } from "@radix-ui/react-tooltip";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

function ConnectionUpdateNotice() {
  return (
    <span role="status" className="text-xs text-muted-foreground">
      Waiting for a connection update. If it does not finish, save your work and reload the page.
    </span>
  );
}

export default function ConnectionManager() {
  const { data: session } = useSession();
  const { toast } = useToast();
  const { setIndicator } = useContext(IndicatorContext);
  const {
    additionalConnections,
    connectionListComplete,
    discoveryFailed,
    retryConnectionDiscovery,
    connectionRemovalMode,
    addConnection,
    removeConnection,
    activeConnectionId,
    selectConnection,
    runConnectionMutation,
    switchPending,
    waitingForConnectionUpdate,
  } = useContext(ConnectionContext);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<{ conn: SessionConnection; isLast: boolean; isActive: boolean } | null>(null);
  const [removing, setRemoving] = useState(false);

  const handleSelect = useCallback(async (connId: string) => {
    try {
      await selectConnection(connId);
    } catch (error) {
      console.error("Failed to switch connection:", error);
      toast({ title: "Failed to switch connection", variant: "destructive" });
    }
  }, [selectConnection, toast]);

  const handleRemove = useCallback((e: React.MouseEvent, conn: SessionConnection) => {
    e.stopPropagation();
    e.preventDefault();
    const mode = connectionRemovalMode(conn.id);
    if (mode === null) {
      toast({ title: "Connection list unavailable", description: "Retry loading connections before signing out.", variant: "destructive" });
      return;
    }
    // Open the confirmation dialog. The actual removal/sign-out happens in
    // confirmRemove() so the user is always asked first — this avoids the
    // surprise of accidentally killing their last connection (which performs
    // a full browser sign-out and tears down all session state).
    setRemoveTarget({
      conn,
      isLast: mode === "last",
      isActive: conn.id === (activeConnectionId ?? session?.activeConnectionId),
    });
  }, [connectionRemovalMode, toast, activeConnectionId, session?.activeConnectionId]);

  const confirmRemove = useCallback(async () => {
    if (!removeTarget) return;
    const { conn, isLast } = removeTarget;
    const connId = conn.id;

    setRemoving(true);
    try {
      await runConnectionMutation(async ({ isCurrent, removeActive, select }) => {
        const mode = connectionRemovalMode(connId);
        if (mode === null || (mode === "last") !== isLast) {
          toast({ title: "Connection list changed", description: "Review the connection list before signing out.", variant: "destructive" });
          setRemoveTarget(null);
          return;
        }
        if (isLast) {
          await signOut({ callbackUrl: "/login?signedOut=true" });
          return;
        }

        const guardedToast: ToastFn = (...args) => { if (isCurrent()) toast(...args); };
        const guardedIndicator: typeof setIndicator = indicator => { if (isCurrent()) setIndicator(indicator); };
        const result = await securedFetch(`/api/connections/${encodeURIComponent(connId)}`, {
          method: "DELETE",
        }, guardedToast, guardedIndicator);
        if (!isCurrent()) return;

        if (result.ok) {
          const remaining = removeConnection(connId);
          setRemoveTarget(null);
          toast({ title: "Connection removed" });

          if (removeActive(connId) && remaining.length > 0) {
            const newActive = remaining[remaining.length - 1].id;
            try {
              if (!await select(newActive, null) || !isCurrent()) return;
            } catch (error) {
              console.error("Failed to switch connection after removal:", error);
              if (isCurrent()) toast({ title: "Failed to switch to remaining connection", variant: "destructive" });
              setRemoveTarget(null);
              return;
            }
          }
        } else {
          toast({ title: "Failed to remove connection", variant: "destructive" });
        }
        setRemoveTarget(null);
      });
    } catch (error) {
      console.error("Failed to remove connection:", error);
      toast({ title: "Failed to remove connection", variant: "destructive" });
      setRemoveTarget(null);
    } finally {
      setRemoving(false);
    }
  }, [removeTarget, toast, removeConnection, setIndicator, runConnectionMutation, connectionRemovalMode]);

  const handleAddConnection = useCallback(async (credentials: LoginFormCredentials) => {
    await runConnectionMutation(async ({ isCurrent, select }) => {
      const guardedToast: ToastFn = (...args) => { if (isCurrent()) toast(...args); };
      const guardedIndicator: typeof setIndicator = indicator => { if (isCurrent()) setIndicator(indicator); };
      const result = await securedFetch("/api/connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          host: credentials.host || undefined,
          port: credentials.port || undefined,
          username: credentials.username,
          password: credentials.password,
          tls: credentials.tls,
          ca: credentials.ca || undefined,
          cert: credentials.cert || undefined,
          key: credentials.key || undefined,
        }),
      }, guardedToast, guardedIndicator);
      if (!isCurrent()) return;

      if (result.ok) {
        const json = await result.json();
        if (!isCurrent()) return;
        const newConn: SessionConnection = json.connection;
        addConnection(newConn);
        try {
          if (!await select(newConn.id) || !isCurrent()) return;
        } catch (error) {
          console.error("Failed to switch to new connection:", error);
          if (isCurrent()) toast({ title: "Connection added but switch failed", variant: "destructive" });
          return;
        }
        toast({ title: `Connection added for ${credentials.username}` });
        setDialogOpen(false);
      } else {
        throw await connectionResponseError(result);
      }
    });
  }, [toast, addConnection, setIndicator, runConnectionMutation]);

  // Use the explicitly active connection, or fall back to the first one while
  // activeConnectionId is still being resolved (e.g. on initial page load).
  const effectiveActiveId = activeConnectionId ?? session?.activeConnectionId;

  const activeConn =
    additionalConnections.find(c => c.id === effectiveActiveId) ??
    additionalConnections[0] ??
    null;

  const getConnectionLabel = (conn: SessionConnection) => `${conn.username}@${conn.host}:${conn.port}`;

  return (
    <>
      {waitingForConnectionUpdate && !dialogOpen && !removeTarget && <ConnectionUpdateNotice />}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="connections-dropdown-trigger"
            disabled={switchPending}
            className="flex items-center gap-1 text-sm hover:text-primary transition-colors"
          >
            <span>Connections</span>
            <ChevronDown size={14} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-[300px]" data-testid="connections-dropdown-content">
          <DropdownMenuLabel>Connections</DropdownMenuLabel>
          <DropdownMenuSeparator />

          {discoveryFailed && (
            <DropdownMenuItem onClick={retryConnectionDiscovery} data-testid="retry-connection-discovery">
              Retry loading connections
            </DropdownMenuItem>
          )}

          {/* All connections shown equally */}
          {additionalConnections.map((conn) => (
            <DropdownMenuItem
              key={conn.id}
              data-testid={`connection-item-${conn.id}`}
              className="flex items-center justify-between gap-2 px-2 py-2 cursor-pointer"
              disabled={!connectionListComplete}
              onClick={() => handleSelect(conn.id)}
            >
              <Tooltip>
                <TooltipTrigger className="flex items-center gap-2 min-w-0">
                  {activeConn?.id === conn.id && <Check size={14} className="shrink-0 text-primary" />}
                  {activeConn?.id !== conn.id && <span className="w-[14px]" />}
                  <span className="truncate font-medium">{getConnectionLabel(conn)}</span>
                  <span className="text-xs text-muted-foreground shrink-0">{conn.role}</span>
                </TooltipTrigger>
                <TooltipContent>
                  {getConnectionLabel(conn)}
                </TooltipContent>
              </Tooltip>
              <button
                type="button"
                disabled={!connectionListComplete}
                className="p-1 rounded hover:bg-destructive/10 transition-colors shrink-0"
                onClick={(e) => handleRemove(e, conn)}
                aria-label={`Sign out of connection ${getConnectionLabel(conn)}`}
                title={`Sign out of this connection (${getConnectionLabel(conn)})`}
                data-testid={`connection-logout-${conn.id}`}
              >
                <LogOut size={12} className="text-destructive" />
              </button>
            </DropdownMenuItem>
          ))}

          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="flex items-center gap-2 px-2 py-2 cursor-pointer text-primary"
            disabled={!connectionListComplete}
            onClick={() => {
              setDialogOpen(true);
            }}
          >
            <Plus size={14} />
            <span>Add Connection</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Add Connection Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add Connection</DialogTitle>
            <DialogDescription>Connect to another FalkorDB instance using ACL credentials.</DialogDescription>
          </DialogHeader>
          {waitingForConnectionUpdate && <ConnectionUpdateNotice />}
          <LoginForm
            onSubmit={handleAddConnection}
            submitButtonLabel="Add Connection"
          />
        </DialogContent>
      </Dialog>

      {/* Confirm per-connection sign-out dialog */}
      {removeTarget && (() => {
        const { conn: targetConn, isLast, isActive } = removeTarget;
        const label = getConnectionLabel(targetConn);
        return (
          <Dialog
            open
            onOpenChange={(open) => { if (!open && (!removing || waitingForConnectionUpdate)) setRemoveTarget(null); }}
          >
            <DialogContent className="max-w-md" data-testid="connectionLogoutDialog">
              <DialogHeader>
                <DialogTitle>{isLast ? "Logout All?" : "Logout from this connection?"}</DialogTitle>
                <DialogDescription>
                  {isLast
                    ? `${label} is your only connection. In addition to logging out of it, this will end your FalkorDB Browser session, remove all stored connection credentials from this session, and require you to log in again to reconnect.`
                    : `This will close the connection to ${label} and remove it from your session. Your other connections will remain active.`}
                  {(isLast || isActive) && " Save or copy any unsaved Cypher before continuing; the current editor and graph will be cleared."}
                </DialogDescription>
              </DialogHeader>
              {waitingForConnectionUpdate && <ConnectionUpdateNotice />}
              <div className="flex justify-end gap-2">
                <Button
                  data-testid="connectionLogoutCancel"
                  variant="Cancel"
                  label={removing && waitingForConnectionUpdate ? "Close" : "Cancel"}
                  disabled={removing && !waitingForConnectionUpdate}
                  onClick={() => setRemoveTarget(null)}
                />
                <Button
                  data-testid="connectionLogoutConfirm"
                  variant="Delete"
                  label={isLast ? "Logout All" : "Logout"}
                  onClick={confirmRemove}
                  isLoading={removing}
                />
              </div>
            </DialogContent>
          </Dialog>
        );
      })()}
    </>
  );
}
