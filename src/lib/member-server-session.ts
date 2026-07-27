import "server-only";

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { cookies } from "next/headers";

import { normalizeEmail } from "@/lib/member";
import { normalizeAddress } from "@/lib/thirdweb-webhooks";

export const MEMBER_SERVER_SESSION_COOKIE = "member_session";
export const MEMBER_SERVER_SESSION_MAX_AGE_SECONDS = 30 * 60;
export const MEMBER_SERVER_SESSION_CHALLENGE_COOKIE = "member_session_challenge";
export const MEMBER_SERVER_SESSION_CHALLENGE_MAX_AGE_SECONDS = 5 * 60;

type MemberServerSessionPayload = {
  email: string;
  exp: number;
  iat: number;
  v: 1;
  walletAddress: string;
};

type MemberServerSessionChallengePayload = {
  email: string;
  exp: number;
  iat: number;
  nonce: string;
  v: 1;
  walletAddress: string;
};

function getMemberSessionSecret() {
  const dedicatedSecret = process.env.MEMBER_SESSION_SECRET?.trim();

  if (dedicatedSecret) {
    return dedicatedSecret;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("MEMBER_SESSION_SECRET is required in production.");
  }

  return (
    process.env.NEXTAUTH_SECRET?.trim() ||
    process.env.THIRDWEB_SECRET_KEY?.trim() ||
    ""
  );
}

function toBase64Url(value: string | Buffer) {
  return Buffer.from(value).toString("base64url");
}

function signPayload(payload: string) {
  const secret = getMemberSessionSecret();

  if (!secret) {
    throw new Error("MEMBER_SESSION_SECRET is not configured.");
  }

  return createHmac("sha256", secret).update(payload).digest("base64url");
}

function safeSignatureEqual(left: string, right: string) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);

  return (
    leftBuffer.length === rightBuffer.length &&
    timingSafeEqual(leftBuffer, rightBuffer)
  );
}

function createSessionValue({
  email,
  now = Date.now(),
  walletAddress,
}: {
  email: string;
  now?: number;
  walletAddress: string;
}) {
  const issuedAt = Math.floor(now / 1000);
  const payload: MemberServerSessionPayload = {
    email: normalizeEmail(email),
    exp: issuedAt + MEMBER_SERVER_SESSION_MAX_AGE_SECONDS,
    iat: issuedAt,
    v: 1,
    walletAddress: normalizeAddress(walletAddress),
  };
  const encodedPayload = toBase64Url(JSON.stringify(payload));
  const signature = signPayload(encodedPayload);

  return `${encodedPayload}.${signature}`;
}

function createChallengeValue({
  email,
  now = Date.now(),
  walletAddress,
}: {
  email: string;
  now?: number;
  walletAddress: string;
}) {
  const issuedAt = Math.floor(now / 1000);
  const payload: MemberServerSessionChallengePayload = {
    email: normalizeEmail(email),
    exp: issuedAt + MEMBER_SERVER_SESSION_CHALLENGE_MAX_AGE_SECONDS,
    iat: issuedAt,
    nonce: randomBytes(24).toString("base64url"),
    v: 1,
    walletAddress: normalizeAddress(walletAddress),
  };
  const encodedPayload = toBase64Url(JSON.stringify(payload));

  return `${encodedPayload}.${signPayload(encodedPayload)}`;
}

function parseSessionValue(value?: string | null, now = Date.now()) {
  if (!value) {
    return null;
  }

  const [encodedPayload, signature] = value.split(".");

  if (!encodedPayload || !signature) {
    return null;
  }

  let expectedSignature: string;

  try {
    expectedSignature = signPayload(encodedPayload);
  } catch {
    return null;
  }

  if (!safeSignatureEqual(signature, expectedSignature)) {
    return null;
  }

  try {
    const payload = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8"),
    ) as Partial<MemberServerSessionPayload>;
    const email = normalizeEmail(payload.email ?? "");
    const walletAddress = normalizeAddress(payload.walletAddress ?? "");

    if (
      payload.v !== 1 ||
      !email ||
      !walletAddress ||
      typeof payload.iat !== "number" ||
      typeof payload.exp !== "number" ||
      payload.exp <= Math.floor(now / 1000)
    ) {
      return null;
    }

    return {
      email,
      exp: payload.exp,
      iat: payload.iat,
      v: 1,
      walletAddress,
    } satisfies MemberServerSessionPayload;
  } catch {
    return null;
  }
}

function parseChallengeValue(value?: string | null, now = Date.now()) {
  if (!value) {
    return null;
  }

  const [encodedPayload, signature] = value.split(".");

  if (!encodedPayload || !signature) {
    return null;
  }

  let expectedSignature: string;

  try {
    expectedSignature = signPayload(encodedPayload);
  } catch {
    return null;
  }

  if (!safeSignatureEqual(signature, expectedSignature)) {
    return null;
  }

  try {
    const payload = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8"),
    ) as Partial<MemberServerSessionChallengePayload>;
    const email = normalizeEmail(payload.email ?? "");
    const walletAddress = normalizeAddress(payload.walletAddress ?? "");

    if (
      payload.v !== 1 ||
      !email ||
      !walletAddress ||
      !payload.nonce ||
      typeof payload.iat !== "number" ||
      typeof payload.exp !== "number" ||
      payload.exp <= Math.floor(now / 1000)
    ) {
      return null;
    }

    return {
      email,
      exp: payload.exp,
      iat: payload.iat,
      nonce: payload.nonce,
      v: 1,
      walletAddress,
    } satisfies MemberServerSessionChallengePayload;
  } catch {
    return null;
  }
}

export async function readMemberServerSession() {
  const cookieStore = await cookies();

  return parseSessionValue(
    cookieStore.get(MEMBER_SERVER_SESSION_COOKIE)?.value,
  );
}

export async function createMemberServerSessionChallenge({
  email,
  walletAddress,
}: {
  email: string;
  walletAddress: string;
}) {
  const normalizedEmail = normalizeEmail(email);
  const normalizedWalletAddress = normalizeAddress(walletAddress);

  if (!normalizedEmail || !normalizedWalletAddress) {
    throw new Error("A valid email and wallet address are required.");
  }

  const cookieStore = await cookies();
  const value = createChallengeValue({
    email: normalizedEmail,
    walletAddress: normalizedWalletAddress,
  });
  const challenge = parseChallengeValue(value);

  if (!challenge) {
    throw new Error("Unable to create a member session challenge.");
  }

  cookieStore.set({
    httpOnly: true,
    maxAge: MEMBER_SERVER_SESSION_CHALLENGE_MAX_AGE_SECONDS,
    name: MEMBER_SERVER_SESSION_CHALLENGE_COOKIE,
    path: "/",
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    value,
  });

  return challenge;
}

export async function readMemberServerSessionChallenge() {
  const cookieStore = await cookies();

  return parseChallengeValue(
    cookieStore.get(MEMBER_SERVER_SESSION_CHALLENGE_COOKIE)?.value,
  );
}

export async function clearMemberServerSessionChallengeCookie() {
  const cookieStore = await cookies();

  cookieStore.set({
    httpOnly: true,
    maxAge: 0,
    name: MEMBER_SERVER_SESSION_CHALLENGE_COOKIE,
    path: "/",
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    value: "",
  });
}

export function buildMemberServerSessionChallengeMessage(
  challenge: MemberServerSessionChallengePayload,
) {
  return [
    "Sign in to 1066friend+.",
    "",
    `Email: ${challenge.email}`,
    `Wallet: ${challenge.walletAddress}`,
    `Nonce: ${challenge.nonce}`,
    `Issued At: ${new Date(challenge.iat * 1000).toISOString()}`,
    `Expires At: ${new Date(challenge.exp * 1000).toISOString()}`,
  ].join("\n");
}

export function readMemberServerSessionFromCookieHeader(
  cookieHeader?: string | null,
) {
  if (!cookieHeader) {
    return null;
  }

  const sessionCookie = cookieHeader
    .split(";")
    .map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(`${MEMBER_SERVER_SESSION_COOKIE}=`));

  if (!sessionCookie) {
    return null;
  }

  const rawValue = sessionCookie.slice(MEMBER_SERVER_SESSION_COOKIE.length + 1);

  try {
    return parseSessionValue(decodeURIComponent(rawValue));
  } catch {
    return parseSessionValue(rawValue);
  }
}

export async function setMemberServerSessionCookie({
  email,
  walletAddress,
}: {
  email: string;
  walletAddress: string;
}) {
  const cookieStore = await cookies();

  cookieStore.set({
    httpOnly: true,
    maxAge: MEMBER_SERVER_SESSION_MAX_AGE_SECONDS,
    name: MEMBER_SERVER_SESSION_COOKIE,
    path: "/",
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    value: createSessionValue({ email, walletAddress }),
  });
}

export async function clearMemberServerSessionCookie() {
  const cookieStore = await cookies();

  // Overwrite with an already-expired cookie that mirrors the attributes used in
  // setMemberServerSessionCookie (path, sameSite, secure). A bare delete(name)
  // can fail to match the original cookie's scope/attributes on some setups,
  // which left the httpOnly member_session cookie in place after logout — pages
  // kept serving member data even though the header showed "signed out".
  cookieStore.set({
    httpOnly: true,
    maxAge: 0,
    name: MEMBER_SERVER_SESSION_COOKIE,
    path: "/",
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    value: "",
  });
}
