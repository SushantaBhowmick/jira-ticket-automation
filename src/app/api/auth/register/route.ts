import { connection } from "next/server";
import { dbQuery } from "@/db/pool";
import { ensureSchema, seedStarterRolesForTenant } from "@/db/schema";
import { hashPassword, randomToken } from "@/lib/crypto";
import { AppError, errorResponse, readJsonBody } from "@/lib/errors";
import { assertSameOrigin, createSession } from "@/lib/session";
import { recordActivity, recordTrafficEvent } from "@/services/activity.service";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(request: Request) {
  await connection();
  const started = Date.now();
  try {
    assertSameOrigin(request);
    await ensureSchema();
    const body = asRecord(await readJsonBody(request));
    const email = readString(body.email, "email").toLowerCase();
    const displayName = readString(body.displayName, "displayName");
    const password = readString(body.password, "password");
    const companyName = typeof body.companyName === "string" ? body.companyName.trim() : "";
    const timezone = typeof body.timezone === "string" && body.timezone.trim() ? body.timezone.trim() : "UTC";

    if (!EMAIL_PATTERN.test(email)) {
      throw new AppError(400, "Enter a valid work email address.", { details: { field: "email" } });
    }
    if (password.length < 8) {
      throw new AppError(400, "Password must be at least 8 characters.", { details: { field: "password" } });
    }

    const existing = await dbQuery<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [email]);
    if (existing.rows[0]) {
      throw new AppError(409, "An account with this email already exists. Sign in instead.");
    }

    const userCountRes = await dbQuery<{ count: string }>(`SELECT COUNT(*)::text AS count FROM users`);
    const isFirstPlatformUser = Number(userCountRes.rows[0]?.count ?? "0") === 0;
    const configuredAdmins = (process.env.PLATFORM_ADMIN_EMAILS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const isPlatformAdmin = isFirstPlatformUser || configuredAdmins.includes(email);

    const slug = buildTenantSlug(companyName || email.split("@")[1]?.split(".")[0] || "workspace");
    const tenantLookup = await dbQuery<{ id: string }>(`SELECT id FROM tenants WHERE slug = $1`, [slug]);

    let tenantId: string;
    let roleKey: string;
    if (tenantLookup.rows[0]) {
      tenantId = tenantLookup.rows[0].id;
      const memberCount = await dbQuery<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM tenant_memberships WHERE tenant_id = $1`,
        [tenantId],
      );
      roleKey = Number(memberCount.rows[0]?.count ?? "0") === 0 ? "project_admin" : "developer";
    } else {
      tenantId = `tenant_${randomToken(8)}`;
      const name = companyName || slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
      await dbQuery(
        `INSERT INTO tenants (id, slug, name, timezone, worklog_start_time)
         VALUES ($1, $2, $3, $4, '09:00:00')`,
        [tenantId, slug, name, timezone],
      );
      await seedStarterRolesForTenant(tenantId);
      roleKey = "project_admin";
    }

    const roleRes = await dbQuery<{ id: string }>(
      `SELECT id FROM tenant_roles WHERE tenant_id = $1 AND key = $2 LIMIT 1`,
      [tenantId, roleKey],
    );
    const roleId = roleRes.rows[0]?.id;
    if (!roleId) {
      throw new AppError(500, "Could not assign a workspace role.");
    }

    const userId = `usr_${randomToken(10)}`;
    const passwordHash = hashPassword(password);
    await dbQuery(
      `INSERT INTO users (id, email, display_name, password_hash, is_platform_admin)
       VALUES ($1, $2, $3, $4, $5)`,
      [userId, email, displayName, passwordHash, isPlatformAdmin],
    );
    await dbQuery(
      `INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id, status)
       VALUES ($1, $2, $3, $4, 'active')`,
      [`mem_${randomToken(10)}`, tenantId, userId, roleId],
    );

    await createSession(userId, tenantId);
    await recordActivity({
      tenantId,
      actorUserId: userId,
      action: "user.registered",
      outcome: "success",
      metadata: { roleKey },
    });
    await recordTrafficEvent({
      request,
      path: "/api/auth/register",
      statusCode: 201,
      durationMs: Date.now() - started,
      tenantId,
      userId,
      clientTimezone: timezone,
    });

    return Response.json(
      {
        success: true,
        user: { id: userId, email, displayName, isPlatformAdmin },
        tenantId,
        roleKey,
      },
      { status: 201 },
    );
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

function buildTenantSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || "workspace";
}
