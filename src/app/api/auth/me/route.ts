import { connection } from "next/server";
import { errorResponse } from "@/lib/errors";
import { getOptionalAuth } from "@/lib/session";
import {
  isAtlassianOAuthConfigured,
  listUserJiraConnections,
} from "@/services/atlassian-oauth.service";

export async function GET() {
  await connection();
  try {
    const auth = await getOptionalAuth();
    if (!auth) {
      return Response.json({
        authenticated: false,
        oauthConfigured: isAtlassianOAuthConfigured(),
      });
    }
    const connections = await listUserJiraConnections(auth.tenant.id, auth.user.id);
    return Response.json({
      authenticated: true,
      oauthConfigured: isAtlassianOAuthConfigured(),
      user: auth.user,
      tenant: auth.tenant,
      role: auth.role,
      permissions: auth.permissions,
      jiraConnections: connections,
      activeConnection: connections.find((c) => c.isActive) ?? null,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
