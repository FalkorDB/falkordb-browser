import { NextRequest, NextResponse } from "next/server";
// eslint-disable-next-line import/no-extraneous-dependencies
import { SignJWT } from "jose";
import crypto from "crypto";
import { newClient, closeCachedConnection, generateTimeUUID, PAT_BINDING_VERSION } from "../../[...nextauth]/options";
import { storeEncryptedCredential, getAuthSecret } from "../../tokenUtils";
import { login, validateBody, MAX_TOKEN_TTL_SECONDS } from "../../../validate-body";
import { quoteForLog } from "../../../../../lib/logText.ts";

// Typed shape for the validated login request body
type LoginInput = {
  username?: string;
  password?: string;
  host?: string;
  port?: string | number;
  tls?: string | boolean;
  ca?: string;
  cert?: string;
  key?: string;
  name?: string;
  expiresAt?: string | null;
  ttlSeconds?: number | undefined;
};

/**
 * POST /api/auth/tokens/credentials
 * Generate JWT token with direct credentials (external/API/CLI)
 *
 * This endpoint is for users who are NOT logged in and need to authenticate
 * with credentials to generate a token.
 *
 * For browser users with existing session, use POST /api/auth/tokens instead.
 */
// eslint-disable-next-line import/prefer-default-export
export async function POST(request: NextRequest) {
  try {
    // 1. Validate JWT secret
    const authSecret = getAuthSecret();
    if (!authSecret) {
      return NextResponse.json(
        { message: "Server configuration error: AUTH_SECRET or NEXTAUTH_SECRET not set" },
        { status: 500 }
      );
    }
    const jwtSecret = new TextEncoder().encode(authSecret);

    // 2. Parse and validate request body
    let body;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { message: "Invalid JSON in request body" },
        { status: 400 }
      );
    }

    // Validate body using Zod schema
    const validation = validateBody(login, body);
    if (!validation.success) {
      return NextResponse.json(
        { message: validation.error },
        { status: 400 }
      );
    }

    const {
      username = "default",
      password = "",
      host = "localhost",
      port = "6379",
      tls = "false",
      ca,
      cert,
      key,
      name = "API Token",
      expiresAt = null,
      ttlSeconds = undefined,
    } = validation.data as LoginInput;

    // API tokens cannot carry mTLS material. This route persists neither the client
    // certificate nor its key, so a token issued with them would authenticate once
    // against the cached connection and then fail on every reconnect after a restart
    // or cache eviction. Refuse at issue time rather than hand out a token that
    // breaks later for a reason nothing here explains.
    if (cert || key) {
      return NextResponse.json(
        {
          message:
            "Client certificate authentication is not supported for API tokens; use a password-based token.",
        },
        { status: 400 }
      );
    }

    // 3. Authenticate user with provided credentials
    let authenticatedUser;
    let userPassword;
    const userId = crypto.randomUUID();
    try {
      // Generate random UUID for JWT token
      userPassword = password || "";

      const { role } = await newClient(
        {
          host,
          port: String(port),
          username: username || "",
          password: userPassword === "" ? undefined : userPassword,
          tls: String(tls),
          ca: ca || "undefined",
        },
        userId
      );

      authenticatedUser = {
        id: userId,
        host,
        port: parseInt(String(port), 10),
        username: username || "default",
        tls: tls === "true" || tls === true,
        ca,
        role,
      };
    } catch (connectionError) {
      // eslint-disable-next-line no-console
      console.error("FalkorDB connection error for user:", quoteForLog(username), "at", quoteForLog(host), quoteForLog(port), quoteForLog(connectionError));
      return NextResponse.json(
        { message: "Invalid credentials or connection failed" },
        { status: 401 }
      );
    } finally {
      await closeCachedConnection(userId);
    }

    // 4. Validate expiration parameters
    let expiresAtDate: Date | null = null;
    if (expiresAt) {
      expiresAtDate = new Date(expiresAt);
      if (expiresAtDate <= new Date()) {
        return NextResponse.json(
          { message: "Expiration date must be in the future" },
          { status: 400 }
        );
      }
    }
    if (ttlSeconds !== undefined && (ttlSeconds > MAX_TOKEN_TTL_SECONDS || ttlSeconds < 1)) {
      return NextResponse.json(
        { message: `Invalid TTL value (must be between 1 and ${MAX_TOKEN_TTL_SECONDS} seconds)` },
        { status: 400 }
      );
    }

    // 5. Generate token ID (jti)
    const tokenId = generateTimeUUID();

    // 6. Generate JWT token WITHOUT password
    const currentTime = Math.floor(Date.now() / 1000);
    let expirationTime: number | undefined;
    if (expiresAtDate) {
      expirationTime = Math.floor(expiresAtDate.getTime() / 1000);
    } else if (typeof ttlSeconds === "number") {
      expirationTime = currentTime + ttlSeconds;
    }

    const tokenPayload = {
      sub: authenticatedUser.id,
      jti: tokenId,
      username: authenticatedUser.username,
      role: authenticatedUser.role,
      host: authenticatedUser.host,
      port: authenticatedUser.port,
      tls: authenticatedUser.tls,
      ca: authenticatedUser.ca || undefined,
      iat: currentTime,
      pbv: PAT_BINDING_VERSION,
    };

    const signer = new SignJWT(tokenPayload)
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt();

    if (expirationTime !== undefined) {
      signer.setExpirationTime(expirationTime);
    }

    const token = await signer.sign(jwtSecret);

    // 7. Encrypt password and store token using shared helper
    try {
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      const expiresAtUnix = expirationTime ?? -1;

      await storeEncryptedCredential({
        tokenHash,
        tokenId,
        userId: authenticatedUser.id,
        username: authenticatedUser.username || "default",
        name,
        role: authenticatedUser.role,
        host: authenticatedUser.host || "localhost",
        port: authenticatedUser.port || 6379,
        password: userPassword,
        expiresAtUnix,
      });

      // eslint-disable-next-line no-console
      console.log('Token stored successfully for user:', quoteForLog(authenticatedUser.username), 'tokenId:', tokenId);
    } catch (storageError) {
      // eslint-disable-next-line no-console
      console.error('Failed to store token for user:', quoteForLog(authenticatedUser.username), quoteForLog(storageError));
      return NextResponse.json(
        { message: "Failed to store token" },
        { status: 500 }
      );
    }

    // 8. Return JWT token
    return NextResponse.json(
      {
        message: "Token created successfully",
        token
      },
      { status: 200 }
    );
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error("Token generation error:", error);
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500 }
    );
  }
}
