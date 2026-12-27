import type { AclSaveStatus } from "../app/api/user/model.ts";

export const PASSWORD_CHANGE_NOTICE_KEY = "passwordChangeNotice";
export const PASSWORD_CHANGE_LOGOUT_TARGET_KEY = "passwordChangeLogoutTarget";
export const PASSWORD_CHANGE_RECOVERY_EVENT = "password-change-recovery";

export type PasswordChangeRecovery = {
    connection: { host: string; port: number; username: string; tls: boolean };
    aclSaveStatus: AclSaveStatus;
};

let passwordChangeLogoutTarget: string | undefined;
let passwordChangeRecovery: { details: PasswordChangeRecovery; stillApplicable: () => boolean } | undefined;

export function queuePasswordChangeRecovery(details: PasswordChangeRecovery, stillApplicable: () => boolean): void {
    passwordChangeRecovery = { details, stillApplicable };
}

export function consumePasswordChangeRecovery(): PasswordChangeRecovery | undefined {
    const pending = passwordChangeRecovery;
    passwordChangeRecovery = undefined;
    return pending?.stillApplicable() ? pending.details : undefined;
}

export function shouldApplyPasswordChangeRecovery(options: {
    status: "loading" | "authenticated" | "unauthenticated";
    explicitTarget: boolean;
    interacted: boolean;
    signingIn: boolean;
}): boolean {
    return options.status === "unauthenticated"
        && !options.explicitTarget
        && !options.interacted
        && !options.signingIn;
}

export function clearSettledAutoConnectAttempt<T>(ref: { current: T | null }, attempt: T): void {
    if (ref.current === attempt) ref.current = null;
}

export function getPasswordChangeSignOutTarget(
    responseUrl: string | null | undefined,
    callbackUrl: string,
    currentUrl: string,
): string | undefined {
    if (!responseUrl) return undefined;

    const response = new URL(responseUrl, currentUrl);
    const callback = new URL(callbackUrl, currentUrl);
    const current = new URL(currentUrl);
    return callback.origin === current.origin
        && response.pathname === callback.pathname
        && response.search === callback.search
        ? callbackUrl
        : undefined;
}

export function getPasswordChangePersistenceWarning(status: AclSaveStatus): string {
    switch (status) {
        case "saved":
            return "";
        case "failed":
            return "FalkorDB reported that ACL SAVE failed. Check the server logs and save the ACL configuration again.";
        default:
            return "FalkorDB could not confirm whether the ACL changes were saved to disk; they may already be saved.";
    }
}

export function writePasswordChangeNotice(storage: Pick<Storage, "setItem">, status: AclSaveStatus): void {
    if (status !== "saved" && status !== "failed" && status !== "unknown") {
        console.error("Invalid password-change notice; treating the ACL save outcome as unknown.");
        status = "unknown";
    }
    storage.setItem(PASSWORD_CHANGE_NOTICE_KEY, status);
}

export function consumePasswordChangeNotice(storage: Pick<Storage, "getItem" | "removeItem">): AclSaveStatus | undefined {
    const status = storage.getItem(PASSWORD_CHANGE_NOTICE_KEY);
    storage.removeItem(PASSWORD_CHANGE_NOTICE_KEY);

    switch (status) {
        case "saved":
        case "failed":
        case "unknown":
            return status;
        default:
            return undefined;
    }
}

export function writePasswordChangeLogoutTarget(storage: Pick<Storage, "setItem"> | undefined, target: string): void {
    passwordChangeLogoutTarget = target;
    storage?.setItem(PASSWORD_CHANGE_LOGOUT_TARGET_KEY, target);
}

export function getPasswordChangeLogoutTarget(
    storage: Pick<Storage, "getItem"> | undefined,
    origin: string,
): string | undefined {
    const target = passwordChangeLogoutTarget ?? storage?.getItem(PASSWORD_CHANGE_LOGOUT_TARGET_KEY);
    if (!target) return undefined;

    try {
        const base = new URL(origin);
        const url = new URL(target, base);
        if (url.origin !== base.origin || url.pathname !== "/login") return undefined;
        return `${url.pathname}${url.search}`;
    } catch {
        return undefined;
    }
}

export function consumePasswordChangeLogoutTarget(
    storage: Pick<Storage, "getItem" | "removeItem"> | undefined,
    origin: string,
): string | undefined {
    try {
        const target = getPasswordChangeLogoutTarget(storage, origin);
        storage?.removeItem(PASSWORD_CHANGE_LOGOUT_TARGET_KEY);
        return target;
    } finally {
        passwordChangeLogoutTarget = undefined;
    }
}
