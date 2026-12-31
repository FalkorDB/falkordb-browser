"use client";

import { SignInResponse, signIn, useSession } from "next-auth/react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import useRouter from "@/lib/useAppRouter";
import Image from "next/image";
import Link from "next/link";
import { FileText } from "lucide-react";
import { useTheme } from "next-themes";
import { getTheme } from "@/lib/utils";
import type { PreconfiguredConnectionInfo } from "@/lib/preconfiguredConnection";
import type { AclSaveStatus } from "@/app/api/user/model";
import {
  clearSettledAutoConnectAttempt,
  consumePasswordChangeNotice,
  consumePasswordChangeRecovery,
  getPasswordChangePersistenceWarning,
  PASSWORD_CHANGE_RECOVERY_EVENT,
  shouldApplyPasswordChangeRecovery,
  type PasswordChangeRecovery,
} from "@/lib/password-change-notice";
import Spinning from "@/app/components/ui/spinning";
import Button from "@/app/components/ui/Button";
import LoginForm, { LoginFormCredentials } from "./LoginForm";
import { LoginError } from "@/lib/login-errors";

const AUTO_CONNECT_FAILED =
  "Could not connect with the preconfigured connection. Check the FALKORDB_* environment variables and the server logs, then retry, or log in manually below.";

const LOOKUP_FAILED =
  "Could not read the preconfigured connection. Check the server logs, or log in manually below.";

// A hung lookup must not hold the login form hostage.
const LOOKUP_TIMEOUT_MS = 5000;

export default function LoginPage() {
  const { theme } = useTheme();
  const { currentTheme } = getTheme(theme);
  const router = useRouter();
  const searchParams = useSearchParams();
  const { status, data: session } = useSession();
  const sessionId = session?.user?.id;

  const [mounted, setMounted] = useState(false);
  const [initialHost, setInitialHost] = useState("");
  const [initialPort, setInitialPort] = useState("");
  const [initialUsername, setInitialUsername] = useState("");
  const [initialTLS, setInitialTLS] = useState(false);
  // Undefined until the lookup settles, so the form never flashes before an
  // automatic login takes over.
  const [preconfigured, setPreconfigured] = useState<PreconfiguredConnectionInfo | undefined>();
  const [autoConnectError, setAutoConnectError] = useState("");
  // Bumped by "Retry" to re-run the automatic login. With auto-connect on the
  // lookup withholds the endpoint, so the form below has nothing to prefill
  // and retrying is the only way back to the preconfigured connection.
  const [autoConnectRetries, setAutoConnectRetries] = useState(0);
  const [lookupError, setLookupError] = useState("");
  const [passwordChangeNotice, setPasswordChangeNotice] = useState<AclSaveStatus | undefined>();
  const [passwordChangeRecovery, setPasswordChangeRecovery] = useState<PasswordChangeRecovery | undefined>();
  const passwordChangeNoticeConsumed = useRef(false);
  const autoConnectAttempt = useRef<Promise<SignInResponse | undefined> | null>(null);
  const loginInteracted = useRef(false);
  const recoveredPasswordChange = useRef(false);

  // An explicit logout must not be undone by the next automatic login.
  const signedOut = searchParams.get("signedOut") === "true";
  // Connection params in the URL are a deliberate request for a different
  // instance, so they outrank the preconfigured connection.
  const hasConnectionParams =
    searchParams.get("host") !== null ||
    searchParams.get("port") !== null ||
    searchParams.get("username") !== null ||
    searchParams.get("tls") !== null;

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (passwordChangeNoticeConsumed.current) return;
    passwordChangeNoticeConsumed.current = true;
    try {
      setPasswordChangeNotice(consumePasswordChangeNotice(window.sessionStorage));
    } catch (error) {
      console.error("Failed to read password-change notice:", error);
    }
  }, []);

  useEffect(() => {
    const recover = () => {
      const recovery = consumePasswordChangeRecovery(status, sessionId);
      if (!recovery) return;
      setPasswordChangeNotice(recovery.aclSaveStatus);
      if (!shouldApplyPasswordChangeRecovery({
        explicitTarget: signedOut || hasConnectionParams,
        interacted: loginInteracted.current,
        signingIn: Boolean(autoConnectAttempt.current),
      })) return;
      recoveredPasswordChange.current = true;
      setPasswordChangeRecovery(recovery);
    };

    window.addEventListener(PASSWORD_CHANGE_RECOVERY_EVENT, recover);
    recover();
    return () => window.removeEventListener(PASSWORD_CHANGE_RECOVERY_EVENT, recover);
  }, [status, sessionId, signedOut, hasConnectionParams]);

  useEffect(() => {
    let active = true;

    // A failed lookup is reported rather than read as "nothing configured": an
    // operator who did configure a connection would otherwise be left staring
    // at an empty form with no idea why.
    const reportFailure = (message: string) => {
      setLookupError(message);
      setPreconfigured({ configured: false, autoConnect: false });
    };

    const lookup = async () => {
      try {
        const res = await fetch("/api/connections/preconfigured", {
          signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
        });

        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
          if (active) reportFailure(typeof body?.message === "string" ? body.message : LOOKUP_FAILED);
          return;
        }

        const info = (await res.json()) as PreconfiguredConnectionInfo;
        if (active) setPreconfigured(info);
      } catch {
        // Only the route's own message names something an operator can act on.
        // A throw here is the timeout or the network, and "The operation was
        // aborted" would send them looking in the wrong place.
        if (active) reportFailure(LOOKUP_FAILED);
      }
    };

    void lookup();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    // LoginVerification only redirects an authenticated visitor to /graph, it
    // does not stop rendering this page — so signing in here would race that
    // redirect and open a second session.
    if (status !== "unauthenticated") return undefined;
    if (!preconfigured?.autoConnect || signedOut || hasConnectionParams || recoveredPasswordChange.current) return undefined;

    // StrictMode replays this effect in development. Reuse the attempt already
    // in flight, so the replay still handles the response instead of leaving
    // the page on the spinner forever.
    const attempt = autoConnectAttempt.current ??= signIn("credentials", { redirect: false, preconfigured: "true" });

    // The sign-in can outlive this effect — the user may navigate away or add
    // explicit connection params while it is in flight, and a late redirect
    // would override that.
    let active = true;

    attempt
      .then((res) => {
        clearSettledAutoConnectAttempt(autoConnectAttempt, attempt);
        if (!active) return;
        if (!res || res.error) {
          setAutoConnectError(AUTO_CONNECT_FAILED);
          return;
        }
        router.push("/graph");
      })
      .catch(() => {
        clearSettledAutoConnectAttempt(autoConnectAttempt, attempt);
        if (active) setAutoConnectError(AUTO_CONNECT_FAILED);
      });

    return () => {
      active = false;
    };
  }, [preconfigured, signedOut, hasConnectionParams, router, status, autoConnectRetries]);

  useEffect(() => {
    const hostParam = searchParams.get("host");
    const portParam = searchParams.get("port");
    const usernameParam = searchParams.get("username");
    const tls = searchParams.get("tls");

    // Neither source needs decoding: URLSearchParams already decoded the query
    // params, and the preconfigured values are plain strings. Decoding again
    // corrupts a literal "%25" and throws URIError on a literal "%".

    // The URL can change after the recovery was applied, and an explicit target still wins.
    const recovered = hasConnectionParams ? undefined : passwordChangeRecovery?.connection;
    setInitialHost(recovered?.host ?? hostParam ?? preconfigured?.host ?? "");
    setInitialPort(recovered ? String(recovered.port) : portParam ?? (preconfigured?.port ? String(preconfigured.port) : ""));
    setInitialUsername(recovered?.username ?? usernameParam ?? preconfigured?.username ?? "");
    setInitialTLS(recovered?.tls ?? (tls !== null ? tls === "true" : preconfigured?.tls ?? false));
  }, [searchParams, hasConnectionParams, preconfigured, passwordChangeRecovery]);

  const retryAutoConnect = () => {
    autoConnectAttempt.current = null;
    recoveredPasswordChange.current = false;
    setAutoConnectError("");
    setAutoConnectRetries((n) => n + 1);
  };

  const handleLogin = async (credentials: LoginFormCredentials) => {
    loginInteracted.current = true;
    const params: Record<string, unknown> & { redirect: false } = {
      redirect: false,
      host: credentials.host,
      port: credentials.port,
      tls: credentials.tls,
      ca: credentials.ca,
      cert: credentials.cert,
      key: credentials.key,
    };

    if (credentials.username) {
      params.username = credentials.username;
    }
    if (credentials.password) {
      params.password = credentials.password;
    }

    const res: SignInResponse | undefined = await signIn("credentials", params);

    if (!res || res.error) {
      throw new LoginError(res?.code);
    }

    router.push("/graph");
  };

  // Either the lookup has not settled yet, or it has and an automatic login is
  // on its way — both mean the form would only flash before being replaced.
  // A visit that suppresses auto-connect wants the form, so it never waits.
  // A recovered connection wants it too, until "Retry" asks for auto-connect again;
  // the recovered fields are kept to prefill the form if that attempt fails.
  const autoConnectPossible = !signedOut && !hasConnectionParams && (!passwordChangeRecovery || autoConnectRetries > 0);
  const connecting =
    !autoConnectError &&
    autoConnectPossible &&
    (status !== "unauthenticated" || preconfigured === undefined || preconfigured.autoConnect);

  return (
    <div className="relative h-full w-full flex flex-col">
      <div className="grow basis-0 min-h-0 flex items-center justify-center">
        <div className="flex flex-col gap-2 items-center max-h-full min-h-0 w-[500px] mobile:w-full mobile:max-w-[500px] mobile:px-4">
          {mounted && currentTheme && <Image className="h-20 short:h-14 w-auto shrink-0" priority src={`/icons/Browser-${currentTheme}.svg`} alt="FalkorDB Browser Logo" width={0} height={0} />}
          {/* Only the form scrolls, so the logo and the docs link stay put on a short viewport. */}
          <div className="w-full min-h-0 overflow-y-auto flex flex-col gap-2 px-1">
            {passwordChangeNotice && (
              <p className="text-sm text-center text-green-600" data-testid="passwordChangedMessage">
                Your password was changed. Sign in again with your new password.
              </p>
            )}
            {passwordChangeNotice && passwordChangeNotice !== "saved" && (
              <p className="text-sm text-center text-amber-600" data-testid="aclSaveWarning">
                Your password was changed, but {getPasswordChangePersistenceWarning(passwordChangeNotice)}
              </p>
            )}
            {connecting ? (
              <div className="flex flex-col gap-4 items-center py-10" data-testid="loginAutoConnecting">
                <Spinning />
                <p className="text-sm text-muted">Connecting…</p>
              </div>
            ) : (
              <>
                {autoConnectError && (
                  <div className="flex flex-col gap-2 items-center">
                    <p className="text-sm text-center text-red-500" data-testid="loginAutoConnectError">
                      {autoConnectError}
                    </p>
                    <Button
                      variant="Secondary"
                      label="Retry"
                      title=""
                      onClick={retryAutoConnect}
                      data-testid="loginAutoConnectRetry"
                    />
                  </div>
                )}
                {lookupError && (
                  <p className="text-sm text-center text-red-500" data-testid="loginPreconfiguredError">
                    {lookupError}
                  </p>
                )}
                <div onFocusCapture={() => { loginInteracted.current = true; }} onPointerDownCapture={() => { loginInteracted.current = true; }}>
                  <LoginForm
                    onSubmit={handleLogin}
                    submitButtonLabel="Log in"
                    initialHost={initialHost}
                    initialPort={initialPort}
                    initialUsername={initialUsername}
                    initialTLS={initialTLS}
                  />
                </div>
              </>
            )}
          </div>
          <div className="shrink-0 flex flex-wrap items-center justify-center gap-x-6 gap-y-2">
            <Link
              href="/docs"
              onNavigate={event => { event.preventDefault(); router.push("/docs"); }}
              className="flex items-center gap-2 text-sm text-muted hover:text-primary transition-colors duration-200"
            >
              <FileText className="w-4 h-4" />
              API Documentation
            </Link>
          </div>
        </div>
      </div>
      <div className="h-5 Gradient" />
    </div>
  );
}
