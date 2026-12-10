"use client";

import { useSession } from "next-auth/react";
import { usePathname, useSearchParams } from "next/navigation";
import useRouter from "@/lib/useAppRouter";
import { consumePasswordChangeLogoutTarget, getPasswordChangeLogoutTarget } from "@/lib/password-change-notice";
import { useEffect } from "react";

export default function LoginVerification({ children }: { children: React.ReactNode }) {

    const router = useRouter();
    const { status, data } = useSession();
    const url = usePathname();
    const searchParams = useSearchParams();

    useEffect(() => {
        // Skip authentication redirects for /docs routes
        if (url.startsWith('/docs')) return;

        if (status === "unauthenticated") {
            let target: string | undefined;
            try {
                target = getPasswordChangeLogoutTarget(window.sessionStorage, window.location.origin);
            } catch (error) {
                console.error("Failed to read the password reauthentication redirect:", error);
                target = getPasswordChangeLogoutTarget(undefined, window.location.origin);
            }
            if (target) {
                const targetUrl = new URL(target, window.location.origin);
                if (url !== targetUrl.pathname || searchParams.toString() !== targetUrl.searchParams.toString()) {
                    router.push(target);
                    return;
                }
                try {
                    consumePasswordChangeLogoutTarget(window.sessionStorage, window.location.origin);
                } catch (error) {
                    console.error("Failed to clear the password reauthentication redirect:", error);
                    consumePasswordChangeLogoutTarget(undefined, window.location.origin);
                }
            }
        }

        const hostParam = searchParams.get("host");
        const portParam = searchParams.get("port");
        const usernameParam = searchParams.get("username");
        const tls = searchParams.get("tls");

        const hasConnectionParams = hostParam !== null || portParam !== null || usernameParam !== null || tls !== null;
        const differentConnectionParams = hasConnectionParams && (hostParam !== data?.user.host || portParam !== String(data?.user.port) || usernameParam !== data?.user.username || tls !== String(data?.user.tls));

        if (((url === "/login" || url === "/") && !differentConnectionParams) && status === "authenticated") {
            router.push("/graph");
        } else if (status === "unauthenticated" && url !== "/login") {
            router.push("/login");
        }
    }, [status, url, router, searchParams, data?.user]);

    return children;
}