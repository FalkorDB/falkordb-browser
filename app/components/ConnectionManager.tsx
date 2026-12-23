"use client";

import { useCallback, useContext, useState } from "react";
import { signOut } from "next-auth/react";
import { Check, ChevronDown, LogOut, Plus } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useToast } from "@/components/ui/use-toast";
import { securedFetch, setActiveConnectionIdGlobal } from "@/lib/utils";
import switchSessionConnection from "@/lib/connection-switch";

import { ConnectionContext, IndicatorContext, SessionConnection } from "./provider";
import Button from "./ui/Button";
import LoginForm, { LoginFormCredentials } from "../login/LoginForm";
import { connectionResponseError } from "@/lib/login-errors";
import { Tooltip } from "@radix-ui/react-tooltip";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export default function ConnectionManager() {
  const { toast } = useToast();
  const { setIndicator } = useContext(IndicatorContext);
  const {
    additionalConnections,
    setAdditionalConnections,
    activeConnectionId,
    discoveryFailed,
    discoveryRecovering,
    retryConnectionDiscovery,
    updateSession,
    beginConnectionSwitch,
    endConnectionSwitch,
    confirmConnectionSwitch,
    failConnectionSwitch,
    isLatestSwitch,
  } = useContext(ConnectionContext);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<{ conn: SessionConnection; isLast: boolean } | null>(null);
  const [removing, setRemoving] = useState(false);

  const saveLastActiveConnection = useCallback((id: string) => {
    try {
      localStorage.setItem("lastActiveConnectionId", id);
    } catch (error) {
      console.error("Failed to save the last active connection:", error);
      toast({
        title: "Connection preference unavailable",
        description: "The selected connection may not be restored after a reload.",
        variant: "warning",
      });
    }
  }, [toast]);

  const handleSelect = useCallback(async (connId: string) => {
    // Clicking the already-active connection is a no-op (avoids a stuck gate).
    if (connId === activeConnectionId) return;
    // Block/supersede graph ops while the switch is mid-flight (its global id and
    // React state briefly disagree). The ticket lets us ignore a stale completion
    // if the user starts a newer switch before this one resolves.
    const ticket = beginConnectionSwitch();
    // Set the global ID immediately so periodic timers (memory, count, etc.)
    // that fire DURING the updateSession await use the correct connection and
    // don't fall back to Token DB which might pick the wrong entry.
    setActiveConnectionIdGlobal(connId);
    // Update the JWT so session.user.role is correct before React effects
    // (graph-list reload, query execution) fire. The JWT callback looks up
    // the connection details from Token DB. An unconfirmed update leaves the
    // server's active connection unknown, so keep dispatch blocked.
    try {
      saveLastActiveConnection(connId);
      await switchSessionConnection(updateSession, connId);
    } catch (error) {
      failConnectionSwitch(ticket);
      console.error("Failed to switch connection:", error);
      if (isLatestSwitch(ticket)) toast({ title: "Connection unavailable", description: "The connection switch could not be confirmed.", variant: "destructive" });
      return;
    }
    if (!isLatestSwitch(ticket)) {
      // A newer switch superseded this one — don't publish this (older) target as
      // active; just release this switch's gate slot.
      endConnectionSwitch(ticket);
      return;
    }
    // Update React state AFTER the JWT is updated so the prevActiveConnectionId
    // effect fires with the correct role already in sessionData; that reset
    // effect also clears this switch's gate slot.
    if (!confirmConnectionSwitch(ticket, connId)) {
      failConnectionSwitch(ticket);
      if (isLatestSwitch(ticket)) toast({ title: "Connection unavailable", description: "The connection switch could not be confirmed. Try again.", variant: "destructive" });
    }
  }, [activeConnectionId, updateSession, beginConnectionSwitch, endConnectionSwitch, confirmConnectionSwitch, failConnectionSwitch, isLatestSwitch, saveLastActiveConnection, toast]);

  // Determine whether the user only has one connection. The session always
  // has at least one (the primary), so we treat an empty additionalConnections
  // list as a single connection.
  const isLastConnection = (additionalConnections.length > 0 ? additionalConnections.length : 1) <= 1;

  const handleRemove = useCallback((e: React.MouseEvent, conn: SessionConnection) => {
    e.stopPropagation();
    e.preventDefault();
    // Open the confirmation dialog. The actual removal/sign-out happens in
    // confirmRemove() so the user is always asked first — this avoids the
    // surprise of accidentally killing their last connection (which performs
    // a full browser sign-out and tears down all session state).
    setRemoveTarget({ conn, isLast: isLastConnection });
  }, [isLastConnection]);

  const confirmRemove = useCallback(async () => {
    if (!removeTarget) return;
    const { conn, isLast } = removeTarget;
    const connId = conn.id;

    setRemoving(true);
    try {
      // If this is the last connection, sign out instead.
      if (isLast) {
        await signOut({ callbackUrl: "/login?signedOut=true" });
        return;
      }

      const result = await securedFetch(`/api/connections/${encodeURIComponent(connId)}`, {
        method: "DELETE",
      }, toast, setIndicator);

      if (result.ok) {
        const remaining = additionalConnections.filter(c => c.id !== connId);
        setAdditionalConnections(remaining);

        // If we removed the active connection, switch to the last remaining one.
        if (activeConnectionId === connId && remaining.length > 0) {
          const newActive = remaining[remaining.length - 1].id;
          const ticket = beginConnectionSwitch();
          setActiveConnectionIdGlobal(newActive);
          try {
            saveLastActiveConnection(newActive);
            await switchSessionConnection(updateSession, newActive);
          } catch (error) {
            failConnectionSwitch(ticket);
            console.error("Failed to switch connection after removal:", error);
            if (isLatestSwitch(ticket)) toast({ title: "Connection unavailable", description: "The replacement connection could not be confirmed.", variant: "destructive" });
            setRemoveTarget(null);
            return;
          }

          if (!isLatestSwitch(ticket)) {
            endConnectionSwitch(ticket);
            setRemoveTarget(null);
            return;
          }

          if (!confirmConnectionSwitch(ticket, newActive)) {
            failConnectionSwitch(ticket);
            if (isLatestSwitch(ticket)) toast({ title: "Connection unavailable", description: "The replacement connection could not be confirmed. Try again.", variant: "destructive" });
            setRemoveTarget(null);
            return;
          }
        }

        toast({ title: "Connection removed" });
      } else {
        toast({ title: "Failed to remove connection", variant: "destructive" });
      }
      setRemoveTarget(null);
    } catch {
      toast({ title: "Failed to remove connection", variant: "destructive" });
      setRemoveTarget(null);
    } finally {
      setRemoving(false);
    }
  }, [removeTarget, toast, additionalConnections, setAdditionalConnections, activeConnectionId, setIndicator, updateSession, beginConnectionSwitch, endConnectionSwitch, confirmConnectionSwitch, failConnectionSwitch, isLatestSwitch, saveLastActiveConnection]);

  const handleAddConnection = useCallback(async (credentials: LoginFormCredentials) => {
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
    }, toast, setIndicator);

    if (result.ok) {
      const json = await result.json();
      const newConn = json.connection;
      setAdditionalConnections((prev) => [...prev, newConn]);
      // Auto-switch to the newly added connection
      const ticket = beginConnectionSwitch();
      setActiveConnectionIdGlobal(newConn.id);
      try {
        saveLastActiveConnection(newConn.id);
        await switchSessionConnection(updateSession, newConn.id);
      } catch (error) {
        failConnectionSwitch(ticket);
        console.error("Failed to switch to new connection:", error);
        if (isLatestSwitch(ticket)) toast({ title: "Connection unavailable", description: "The new connection could not be confirmed.", variant: "destructive" });
        return;
      }

      if (!isLatestSwitch(ticket)) {
        endConnectionSwitch(ticket);
        return;
      }

      if (!confirmConnectionSwitch(ticket, newConn.id)) {
        failConnectionSwitch(ticket);
        if (isLatestSwitch(ticket)) toast({ title: "Connection unavailable", description: "The new connection could not be confirmed. Try again.", variant: "destructive" });
        return;
      }
      toast({ title: `Connection added for ${credentials.username}` });
      setDialogOpen(false);
    } else {
      throw await connectionResponseError(result);
    }
  }, [toast, setAdditionalConnections, setIndicator, updateSession, beginConnectionSwitch, endConnectionSwitch, confirmConnectionSwitch, failConnectionSwitch, isLatestSwitch, saveLastActiveConnection]);

  const activeConn = additionalConnections.find(c => c.id === activeConnectionId) ?? null;

  const getConnectionLabel = (conn: SessionConnection) => `${conn.username}@${conn.host}:${conn.port}`;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="connections-dropdown-trigger"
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
            <DropdownMenuItem onClick={retryConnectionDiscovery}>
              Retry connection verification
            </DropdownMenuItem>
          )}

          {/* All connections shown equally */}
          {additionalConnections.map((conn) => (
            <DropdownMenuItem
              key={conn.id}
              data-testid={`connection-item-${conn.id}`}
              disabled={discoveryRecovering}
              className="flex items-center justify-between gap-2 px-2 py-2 cursor-pointer"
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
                disabled={discoveryRecovering}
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
            disabled={discoveryRecovering}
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
          <LoginForm
            onSubmit={handleAddConnection}
            submitButtonLabel="Add Connection"
          />
        </DialogContent>
      </Dialog>

      {/* Confirm per-connection sign-out dialog */}
      {removeTarget && (() => {
        const { conn: targetConn, isLast } = removeTarget;
        const label = getConnectionLabel(targetConn);
        return (
          <Dialog
            open
            onOpenChange={(open) => { if (!open && !removing) setRemoveTarget(null); }}
          >
            <DialogContent className="max-w-md" data-testid="connectionLogoutDialog">
              <DialogHeader>
                <DialogTitle>{isLast ? "Logout All?" : "Logout from this connection?"}</DialogTitle>
                <DialogDescription>
                  {isLast
                    ? `${label} is your only connection. In addition to logging out of it, this will end your FalkorDB Browser session, remove all stored connection credentials from this session, and require you to log in again to reconnect.`
                    : `This will close the connection to ${label} and remove it from your session. Your other connections will remain active.`}
                </DialogDescription>
              </DialogHeader>
              <div className="flex justify-end gap-2">
                <Button
                  data-testid="connectionLogoutCancel"
                  variant="Cancel"
                  label="Cancel"
                  disabled={removing}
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
