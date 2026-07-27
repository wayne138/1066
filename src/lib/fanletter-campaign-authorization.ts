import "server-only";

import { readMemberServerSession } from "@/lib/member-server-session";

function getCampaignOperatorEmails() {
  return new Set(
    (process.env.FANLETTER_CAMPAIGN_OPERATOR_EMAILS ?? "")
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );
}

export async function requireFanletterCampaignOperator() {
  const allowedEmails = getCampaignOperatorEmails();

  if (allowedEmails.size === 0) {
    return Response.json(
      { error: "Campaign operator access is not configured." },
      { status: 503 },
    );
  }

  const session = await readMemberServerSession();

  if (!session?.email) {
    return Response.json({ error: "Member session is required." }, { status: 401 });
  }

  if (!allowedEmails.has(session.email)) {
    return Response.json(
      { error: "Campaign operator permission is required." },
      { status: 403 },
    );
  }

  return null;
}
