import { connection } from "next/server";
import { requireAuth } from "@/lib/session";
import { recordActivity } from "@/services/activity.service";
import { completeAtlassianOAuth } from "@/services/atlassian-oauth.service";

export async function GET(request: Request) {
  await connection();
  const origin = new URL(request.url).origin;
  try {
    const auth = await requireAuth();
    const url = new URL(request.url);
    const errorParam = url.searchParams.get("error");
    if (errorParam) {
      return Response.redirect(
        `${origin}/dashboard?oauthError=${encodeURIComponent(errorParam)}`,
        302,
      );
    }
    const state = url.searchParams.get("state") ?? "";
    const code = url.searchParams.get("code") ?? "";
    if (!state || !code) {
      return Response.redirect(`${origin}/dashboard?oauthError=missing_code`, 302);
    }

    const sites = await completeAtlassianOAuth(state, code, auth.user.id, auth.tenant.id);
    await recordActivity({
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: "jira.connected",
      outcome: "success",
      metadata: { siteCount: sites.length, activeSite: sites[0]?.siteName },
    });

    return Response.redirect(
      `${origin}/dashboard?connected=${sites.length}`,
      302,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Jira connection failed.";
    return Response.redirect(
      `${origin}/dashboard?oauthError=${encodeURIComponent(message)}`,
      302,
    );
  }
}
