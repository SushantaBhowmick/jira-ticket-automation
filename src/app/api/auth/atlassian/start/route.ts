import { connection } from "next/server";
import { errorResponse } from "@/lib/errors";
import { requireAuth } from "@/lib/session";
import { beginAtlassianOAuth } from "@/services/atlassian-oauth.service";

export async function GET() {
  await connection();
  try {
    const auth = await requireAuth();
    const url = await beginAtlassianOAuth(auth.user.id, auth.tenant.id);
    return Response.redirect(url, 302);
  } catch (error) {
    return errorResponse(error);
  }
}
