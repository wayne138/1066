"use client";

import type { Account } from "thirdweb/wallets";

import type {
  MemberRecord,
  SyncMemberRequest,
  SyncMemberResponse,
} from "@/lib/member";

export type ServerMemberSession = {
  email: string;
  member: MemberRecord;
  walletAddress: string;
};

export type ServerMemberSessionResult =
  | (ServerMemberSession & { ok: true })
  | {
      error: string;
      ok: false;
      status: number;
    };

const serverSessionValidationRequests = new Map<
  string,
  Promise<ServerMemberSessionResult>
>();
const memberSyncRequests = new Map<string, Promise<ServerMemberSyncResult>>();
const MEMBER_SESSION_REQUEST_TIMEOUT_MS = 10000;
const MEMBER_SYNC_REQUEST_TIMEOUT_MS = 30000;
const MEMBER_SESSION_TIMEOUT_MESSAGE =
  "Member session request timed out. Please try again.";

export type ServerMemberSyncResult =
  | (SyncMemberResponse & { ok: true })
  | {
      error: string;
      ok: false;
      status: number;
    };

function normalizeEmail(email?: string | null) {
  return email?.trim().toLowerCase() ?? "";
}

function normalizeWalletAddress(walletAddress?: string | null) {
  return walletAddress?.trim().toLowerCase() ?? "";
}

function getMemberSyncRequestKey(input: SyncMemberRequest) {
  return JSON.stringify({
    chainId: input.chainId,
    chainName: input.chainName?.trim() ?? "",
    email: normalizeEmail(input.email),
    fanletterShareCreatorReferralCode:
      input.fanletterShareAttribution?.creatorReferralCode?.trim() ?? "",
    fanletterShareId: input.fanletterShareAttribution?.shareId?.trim() ?? "",
    fanletterShareSponsorSlug:
      input.fanletterShareAttribution?.sponsorSlug?.trim() ?? "",
    fanletterStarId: input.fanletterStarId?.trim() ?? "",
    locale: input.locale?.trim() ?? "",
    referredByCode: input.referredByCode?.trim() ?? "",
    syncMode: input.syncMode ?? "full",
    walletAddress: normalizeWalletAddress(input.walletAddress),
  });
}

function getMemberSyncTimeoutMessage(locale?: string | null) {
  return locale === "ko"
    ? "회원 계정 동기화 시간이 초과되었습니다. 잠시 후 다시 확인을 눌러주세요."
    : "Member account sync timed out. Please try again shortly.";
}

function isAbortLikeError(error: unknown) {
  if (!(error instanceof Error)) {
    return false;
  }

  const message = error.message.toLowerCase();

  return (
    error.name === "AbortError" ||
    error.name === "TimeoutError" ||
    message.includes("abort")
  );
}

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function createTimeoutError(message: string) {
  const error = new Error(message);
  error.name = "TimeoutError";

  return error;
}

type FetchWithTimeoutOptions = {
  timeoutMessage?: string;
  timeoutMs?: number;
};

async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  {
    timeoutMessage = MEMBER_SESSION_TIMEOUT_MESSAGE,
    timeoutMs = MEMBER_SESSION_REQUEST_TIMEOUT_MS,
  }: FetchWithTimeoutOptions = {},
) {
  const controller = new AbortController();
  let didTimeout = false;
  const timeoutId = setTimeout(() => {
    didTimeout = true;
    controller.abort(createTimeoutError(timeoutMessage));
  }, timeoutMs);

  try {
    return await fetch(input, {
      ...init,
      signal: controller.signal,
    });
  } catch (error) {
    if (didTimeout || isAbortLikeError(error)) {
      throw createTimeoutError(timeoutMessage);
    }

    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function parseServerMemberSessionResponse(
  response: Response,
): Promise<ServerMemberSessionResult> {
  const data = (await response.json().catch(() => null)) as
    | Partial<ServerMemberSession>
    | { error?: string }
    | null;

  if (!response.ok) {
    return {
      error:
        data && "error" in data && data.error
          ? data.error
          : "Member session validation failed.",
      ok: false,
      status: response.status,
    };
  }

  const email =
    data && "email" in data ? normalizeEmail(data.email) : "";
  const walletAddress =
    data && "walletAddress" in data
      ? normalizeWalletAddress(data.walletAddress)
      : "";
  const member = data && "member" in data ? data.member : null;

  if (!email || !walletAddress || !member) {
    return {
      error: "Member session response is invalid.",
      ok: false,
      status: 500,
    };
  }

  return {
    email,
    member,
    ok: true,
    walletAddress,
  };
}

export async function readServerMemberSession() {
  try {
    const response = await fetchWithTimeout("/api/session/member", {
      cache: "no-store",
    });

    return parseServerMemberSessionResponse(response);
  } catch (error) {
    return {
      error: getErrorMessage(error, "Member session validation failed."),
      ok: false,
      status: isAbortLikeError(error) ? 408 : 500,
    } satisfies ServerMemberSessionResult;
  }
}

export async function validateServerMemberSession({
  account,
  email,
  walletAddress,
}: {
  account: Account;
  email?: string | null;
  walletAddress?: string | null;
}) {
  const normalizedEmail = normalizeEmail(email);
  const normalizedWalletAddress = normalizeWalletAddress(walletAddress);
  const requestKey = `${normalizedEmail}:${normalizedWalletAddress}`;

  if (!normalizedEmail || !normalizedWalletAddress) {
    return {
      error: "Member session credentials are required.",
      ok: false,
      status: 400,
    } satisfies ServerMemberSessionResult;
  }

  if (normalizeWalletAddress(account.address) !== normalizedWalletAddress) {
    return {
      error: "The connected wallet does not match this session request.",
      ok: false,
      status: 400,
    } satisfies ServerMemberSessionResult;
  }

  const existingRequest = serverSessionValidationRequests.get(requestKey);

  if (existingRequest) {
    return existingRequest;
  }

  const request = fetchWithTimeout(
    `/api/session/member/challenge?email=${encodeURIComponent(normalizedEmail)}&walletAddress=${encodeURIComponent(normalizedWalletAddress)}`,
    { cache: "no-store" },
  )
    .then(async (response) => {
      const challenge = (await response.json().catch(() => null)) as
        | { error?: string; message?: string }
        | null;

      if (!response.ok || !challenge?.message) {
        throw new Error(challenge?.error || "Unable to create a member session challenge.");
      }

      const signature = await account.signMessage({ message: challenge.message });

      return fetchWithTimeout("/api/session/member", {
        body: JSON.stringify({
          email: normalizedEmail,
          signature,
          walletAddress: normalizedWalletAddress,
        }),
        headers: {
          "Content-Type": "application/json",
        },
        method: "POST",
      });
    })
    .then(parseServerMemberSessionResponse)
    .catch(
      (error): ServerMemberSessionResult => ({
        error: getErrorMessage(error, "Member session validation failed."),
        ok: false,
        status: isAbortLikeError(error) ? 408 : 500,
      }),
    );

  serverSessionValidationRequests.set(requestKey, request);

  try {
    return await request;
  } finally {
    serverSessionValidationRequests.delete(requestKey);
  }
}

export async function clearServerMemberSession() {
  await fetchWithTimeout("/api/session/member", { method: "DELETE" }).catch(
    () => null,
  );
}

export async function syncServerMemberRegistration(input: SyncMemberRequest) {
  const requestKey = getMemberSyncRequestKey(input);
  const existingRequest = memberSyncRequests.get(requestKey);
  const timeoutMessage = getMemberSyncTimeoutMessage(input.locale);

  if (existingRequest) {
    return existingRequest;
  }

  const request = fetchWithTimeout(
    "/api/members",
    {
      body: JSON.stringify(input),
      headers: {
        "Content-Type": "application/json",
      },
      method: "POST",
    },
    {
      timeoutMessage,
      timeoutMs: MEMBER_SYNC_REQUEST_TIMEOUT_MS,
    },
  )
    .then(async (response): Promise<ServerMemberSyncResult> => {
      const data = (await response.json().catch(() => null)) as
        | Partial<SyncMemberResponse>
        | { error?: string }
        | null;

      if (!response.ok) {
        return {
          error:
            data && "error" in data && data.error
              ? data.error
              : "Failed to sync member.",
          ok: false,
          status: response.status,
        };
      }

      return {
        justCompleted:
          data && "justCompleted" in data ? Boolean(data.justCompleted) : false,
        member: data && "member" in data ? data.member ?? null : null,
        ok: true,
        validationError:
          data &&
          "validationError" in data &&
          typeof data.validationError === "string"
            ? data.validationError
            : null,
      };
    })
    .catch(
      (error): ServerMemberSyncResult => ({
        error: getErrorMessage(error, timeoutMessage),
        ok: false,
        status: isAbortLikeError(error) ? 408 : 500,
      }),
    );

  memberSyncRequests.set(requestKey, request);

  try {
    return await request;
  } finally {
    memberSyncRequests.delete(requestKey);
  }
}
