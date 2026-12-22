import type { AclSaveStatus } from "../app/api/user/model.ts";

export type PasswordChangeNotice = AclSaveStatus | "password-unknown";

export const PASSWORD_CHANGE_NOTICE_KEY = "passwordChangeNotice";
export const PASSWORD_CHANGE_LOGOUT_TARGET_KEY = "passwordChangeLogoutTarget";

let passwordChangeLogoutTarget: string | undefined;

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
        case "unknown":
            return "FalkorDB could not confirm whether the ACL changes were saved to disk; they may already be saved.";
    }
}

export function writePasswordChangeNotice(storage: Pick<Storage, "setItem">, status: PasswordChangeNotice): void {
    storage.setItem(PASSWORD_CHANGE_NOTICE_KEY, status);
}

function parseNotice(status: string | null | undefined): PasswordChangeNotice | undefined {
    switch (status) {
        case "saved":
        case "failed":
        case "unknown":
        case "password-unknown":
            return status;
        default:
            return undefined;
    }
}

export function consumePasswordChangeNotice(storage: Pick<Storage, "getItem" | "removeItem">): PasswordChangeNotice | undefined {
    const status = storage.getItem(PASSWORD_CHANGE_NOTICE_KEY);
    storage.removeItem(PASSWORD_CHANGE_NOTICE_KEY);
    return parseNotice(status);
}

function readNoticeCookie(document: Pick<Document, "cookie">): string | undefined {
    const prefix = `${PASSWORD_CHANGE_NOTICE_KEY}=`;
    return document.cookie.split("; ").find(cookie => cookie.startsWith(prefix))?.slice(prefix.length);
}

export function writePasswordChangeNoticeCookie(document: Pick<Document, "cookie">, status: PasswordChangeNotice): void {
    document.cookie = `${PASSWORD_CHANGE_NOTICE_KEY}=${status}; Path=/; Max-Age=300; SameSite=Strict`;
    if (readNoticeCookie(document) !== status) throw new Error("Unable to preserve password-change notice cookie");
}

export function consumePasswordChangeNoticeCookie(document: Pick<Document, "cookie">): PasswordChangeNotice | undefined {
    const status = readNoticeCookie(document);
    document.cookie = `${PASSWORD_CHANGE_NOTICE_KEY}=; Path=/; Max-Age=0; SameSite=Strict`;
    return parseNotice(status);
}

export function writePasswordChangeLogoutTarget(target: string): void {
    passwordChangeLogoutTarget = target;
    if (typeof window !== "undefined") {
        try {
            window.sessionStorage.removeItem(PASSWORD_CHANGE_LOGOUT_TARGET_KEY);
        } catch (error) {
            console.error("Failed to remove legacy password-change logout target:", error);
        }
    }
}

export function getPasswordChangeLogoutTarget(origin: string): string | undefined {
    const target = passwordChangeLogoutTarget;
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

export function consumePasswordChangeLogoutTarget(origin: string): string | undefined {
    try {
        return getPasswordChangeLogoutTarget(origin);
    } finally {
        passwordChangeLogoutTarget = undefined;
    }
}
