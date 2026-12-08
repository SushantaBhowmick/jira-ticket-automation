import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { dbQuery } from "@/db/pool";
import { ensureSchema } from "@/db/schema";
import { randomToken, sha256Hex } from "@/lib/crypto";
import { AppError } from "@/lib/errors";
import { assertCapability, type Capability } from "@/lib/permissions";

export const SESSION_COOKIE_NAME = "flowdesk_session";
export const ADMIN_COOKIE_NAME = "flowdesk_admin";
const SESSION_TTL_DAYS = 14;
const ADMIN_COOKIE_TTL_HOURS = 12;

export type AuthContext = {
  sessionId: string;
  user: {
    id: string;
    email: string;
    displayName: string;
    isPlatformAdmin: boolean;
  };
  tenant: {
    id: string;
    slug: string;
    name: string;
    timezone: string;
    worklogStartTime: string;
  };
  role: {
    id: string;
    key: string;
    name: string;
  };
  permissions: string[];
};

export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  if (!origin) return;
  const host = request.headers.get("host");
  if (!host) return;
  try {
    const parsed = new URL(origin);
    if (parsed.host !== host) {
      throw new AppError(403, "Cross-origin state-changing requests are not allowed.");
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(403, "Invalid request origin.");
  }
}

export async function createSession(userId: string, tenantId: string): Promise<string> {
  await ensureSchema();
  const rawToken = randomToken(32);
  const tokenHash = sha256Hex(rawToken);
  const id = `sess_${randomToken(12)}`;
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 86_400_000);

  await dbQuery(
    `INSERT INTO sessions (id, user_id, tenant_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [id, userId, tenantId, tokenHash, expiresAt.toISOString()],
  );

  const store = await cookies();
  store.set(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  });

  return id;
}

export async function destroyCurrentSession(): Promise<void> {
  const store = await cookies();
  const raw = store.get(SESSION_COOKIE_NAME)?.value;
  if (raw) {
    await ensureSchema();
    await dbQuery(`DELETE FROM sessions WHERE token_hash = $1`, [sha256Hex(raw)]);
  }
  store.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}

export async function getOptionalAuth(): Promise<AuthContext | null> {
  const store = await cookies();
  const raw = store.get(SESSION_COOKIE_NAME)?.value;
  if (!raw) return null;

  await ensureSchema();
  const res = await dbQuery<{
    session_id: string;
    user_id: string;
    email: string;
    display_name: string;
    is_platform_admin: boolean;
    tenant_id: string;
    tenant_slug: string;
    tenant_name: string;
    timezone: string;
    worklog_start_time: string;
    role_id: string;
    role_key: string;
    role_name: string;
    permissions: string[];
  }>(
    `SELECT
       s.id AS session_id,
       u.id AS user_id,
       u.email,
       u.display_name,
       u.is_platform_admin,
       t.id AS tenant_id,
       t.slug AS tenant_slug,
       t.name AS tenant_name,
       t.timezone,
       t.worklog_start_time,
       r.id AS role_id,
       r.key AS role_key,
       r.name AS role_name,
       r.permissions
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     JOIN tenants t ON t.id = s.tenant_id
     JOIN tenant_memberships m ON m.user_id = u.id AND m.tenant_id = t.id AND m.status = 'active'
     JOIN tenant_roles r ON r.id = m.role_id AND r.disabled = FALSE
     WHERE s.token_hash = $1 AND s.expires_at > NOW()
     LIMIT 1`,
    [sha256Hex(raw)],
  );

  const row = res.rows[0];
  if (!row) return null;

  return {
    sessionId: row.session_id,
    user: {
      id: row.user_id,
      email: row.email,
      displayName: row.display_name,
      isPlatformAdmin: row.is_platform_admin,
    },
    tenant: {
      id: row.tenant_id,
      slug: row.tenant_slug,
      name: row.tenant_name,
      timezone: row.timezone,
      worklogStartTime: row.worklog_start_time,
    },
    role: {
      id: row.role_id,
      key: row.role_key,
      name: row.role_name,
    },
    permissions: Array.isArray(row.permissions) ? row.permissions : [],
  };
}

export async function requireAuth(capability?: Capability): Promise<AuthContext> {
  const ctx = await getOptionalAuth();
  if (!ctx) {
    throw new AppError(401, "Sign in to continue.");
  }
  if (capability) {
    assertCapability(ctx.permissions, capability);
  }
  return ctx;
}

function adminSigningSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim() || process.env.SETUP_PASSWORD?.trim();
  if (!secret) {
    throw new AppError(503, "SESSION_SECRET or SETUP_PASSWORD is not configured on the server.");
  }
  return secret;
}

export function verifySetupPassword(candidate: string): boolean {
  const expected = process.env.SETUP_PASSWORD?.trim();
  if (!expected) {
    throw new AppError(503, "SETUP_PASSWORD is not configured on the server.");
  }
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function signAdminToken(expiresAtMs: number): string {
  const payload = `admin.${expiresAtMs}`;
  const sig = createHmac("sha256", adminSigningSecret()).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

export function verifyAdminToken(token: string | undefined): boolean {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "admin") return false;
  const expiresAtMs = Number(parts[1]);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) return false;
  const expected = createHmac("sha256", adminSigningSecret())
    .update(`admin.${parts[1]}`)
    .digest("hex");
  const a = Buffer.from(parts[2]);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function createAdminCookie(): Promise<void> {
  const expiresAt = new Date(Date.now() + ADMIN_COOKIE_TTL_HOURS * 3_600_000);
  const token = signAdminToken(expiresAt.getTime());
  const store = await cookies();
  store.set(ADMIN_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  });
}

export async function destroyAdminCookie(): Promise<void> {
  const store = await cookies();
  store.set(ADMIN_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}

export async function requirePlatformAdmin(): Promise<void> {
  const store = await cookies();
  const token = store.get(ADMIN_COOKIE_NAME)?.value;
  if (!verifyAdminToken(token)) {
    throw new AppError(401, "Admin password unlock required.");
  }
}
