import { connection } from "next/server";
import { AppError, errorResponse, readJsonBody } from "@/lib/errors";
import { assertSameOrigin, requireAuth } from "@/lib/session";
import { recordActivity } from "@/services/activity.service";
import {
  listUserJiraConnections,
  selectActiveJiraConnection,
} from "@/services/atlassian-oauth.service";

export async function GET() {
  await connection();
  try {
    const auth = await requireAuth();
    const connections = await listUserJiraConnections(auth.tenant.id, auth.user.id);
    return Response.json({ connections });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  await connection();
  try {
    assertSameOrigin(request);
    const auth = await requireAuth();
    const body = (await readJsonBody(request)) as { connectionId?: unknown };
    if (typeof body?.connectionId !== "string" || !body.connectionId.trim()) {
      throw new AppError(400, "connectionId is required.");
    }
    const active = await selectActiveJiraConnection(
      auth.tenant.id,
      auth.user.id,
      body.connectionId.trim(),
    );
    await recordActivity({
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: "jira.site_switched",
      outcome: "success",
      metadata: { siteName: active.siteName, cloudId: active.cloudId },
    });
    return Response.json({ success: true, activeConnection: active });
  } catch (error) {
    return errorResponse(error);
  }
}
