import {
  buildMemberServerSessionChallengeMessage,
  createMemberServerSessionChallenge,
} from "@/lib/member-server-session";

export const dynamic = "force-dynamic";

function jsonError(message: string, status: number) {
  return Response.json({ error: message }, { status });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const email = url.searchParams.get("email") ?? "";
  const walletAddress = url.searchParams.get("walletAddress") ?? "";

  try {
    const challenge = await createMemberServerSessionChallenge({
      email,
      walletAddress,
    });

    return Response.json({
      expiresAt: new Date(challenge.exp * 1000).toISOString(),
      message: buildMemberServerSessionChallengeMessage(challenge),
    });
  } catch (error) {
    return jsonError(
      error instanceof Error ? error.message : "Unable to create a session challenge.",
      400,
    );
  }
}
