import { connection } from "next/server";
import { dbQuery } from "@/db/pool";
import { ensureSchema } from "@/db/schema";
import { verifyPassword } from "@/lib/crypto";
import { AppError, errorResponse, readJsonBody } from "@/lib/errors";
import { assertSameOrigin, createSession } from "@/lib/session";
import { recordTrafficEvent } from "@/services/activity.service";

export async function POST(request: Request) {
  await connection();
  const started = Date.now();
  try {
    assertSameOrigin(request);
    await ensureSchema();
    const body = asRecord(await readJsonBody(request));
    const email = readString(body.email, "email").toLowerCase();
    const password = readString(body.password, "password");
    const timezone = typeof body.timezone === "string" ? body.timezone.trim() : null;

    const userRes = await dbQuery<{
      id: string;
      email: string;
      display_name: string;
      password_hash: string;
      is_platform_admin: boolean;
    }>(
      `SELECT id, email, display_name, password_hash, is_platform_admin
       FROM users WHERE email = $1 LIMIT 1`,
      [email],
    );
    const user = userRes.rows[0];
    if (!user || !verifyPassword(password, user.password_hash)) {
      await recordTrafficEvent({
        request,
        path: "/api/auth/login",
        statusCode: 401,
        durationMs: Date.now() - started,
        clientTimezone: timezone,
      });
      throw new AppError(401, "Invalid email or password.");
    }

    const memRes = await dbQuery<{ tenant_id: string }>(
      `SELECT tenant_id FROM tenant_memberships
       WHERE user_id = $1 AND status = 'active'
       ORDER BY created_at ASC LIMIT 1`,
      [user.id],
    );
    const tenantId = memRes.rows[0]?.tenant_id;
    if (!tenantId) {
      throw new AppError(403, "Your account does not have an active workspace membership.");
    }

    await createSession(user.id, tenantId);
    await recordTrafficEvent({
      request,
      path: "/api/auth/login",
      statusCode: 200,
      durationMs: Date.now() - started,
      tenantId,
      userId: user.id,
      clientTimezone: timezone,
    });

    return Response.json({
      success: true,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        isPlatformAdmin: user.is_platform_admin,
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AppError(400, "Request body must be a JSON object.");
  }
  return value as Record<string, unknown>;
}

function readString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new AppError(400, `${field} is required.`, { details: { field } });
  }
  return value.trim();
}
