import { connection } from "next/server";
import { readJsonBody } from "@/lib/errors";
import { getOptionalAuth } from "@/lib/session";
import { recordTrafficEvent } from "@/services/activity.service";

export async function POST(request: Request) {
  await connection();
  try {
    const auth = await getOptionalAuth();
    let path = "/";
    let timezone: string | null = null;
    try {
      const body = (await readJsonBody(request)) as { path?: unknown; timezone?: unknown };
      if (typeof body?.path === "string" && body.path.startsWith("/")) {
        path = body.path.slice(0, 200);
      }
      if (typeof body?.timezone === "string" && body.timezone.trim()) {
        timezone = body.timezone.trim().slice(0, 64);
      }
    } catch {
      // Ignore malformed body
    }

    await recordTrafficEvent({
      request,
      path,
      statusCode: 200,
      durationMs: 0,
      tenantId: auth?.tenant.id ?? null,
      userId: auth?.user.id ?? null,
      clientTimezone: timezone,
    });
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false }, { status: 200 });
  }
}
