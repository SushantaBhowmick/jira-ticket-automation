import { connection } from "next/server";
import { errorResponse, readJsonBody } from "@/lib/errors";
import { assertSameOrigin, requireAuth } from "@/lib/session";
import { recordActivity } from "@/services/activity.service";
import { disconnectJiraConnection } from "@/services/atlassian-oauth.service";

export async function POST(request: Request) {
  await connection();
  try {
    assertSameOrigin(request);
    const auth = await requireAuth();
    let connectionId: string | undefined;
    try {
      const body = (await readJsonBody(request)) as { connectionId?: unknown };
      if (typeof body?.connectionId === "string" && body.connectionId.trim()) {
        connectionId = body.connectionId.trim();
      }
    } catch {
      // Optional body
    }
    await disconnectJiraConnection(auth.tenant.id, auth.user.id, connectionId);
    await recordActivity({
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: "jira.disconnected",
      outcome: "success",
      metadata: { connectionId: connectionId ?? "all" },
    });
    return Response.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
