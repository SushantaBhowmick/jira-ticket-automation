import { dbQuery } from "@/db/pool";
import { ensureSchema } from "@/db/schema";
import { decryptSecret, encryptSecret, pkceChallenge, randomToken } from "@/lib/crypto";
import { AppError } from "@/lib/errors";

const ATLASSIAN_AUTH_URL = "https://auth.atlassian.com/authorize";
const ATLASSIAN_TOKEN_URL = "https://auth.atlassian.com/oauth/token";
const ATLASSIAN_RESOURCES_URL = "https://api.atlassian.com/oauth/token/accessible-resources";

export const ATLASSIAN_SCOPES = [
  "read:me",
  "read:jira-user",
  "read:jira-work",
  "write:jira-work",
  "read:board-scope:jira-software",
  "read:sprint:jira-software",
  "offline_access",
].join(" ");

export type OAuthConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
};

export type StoredJiraConnection = {
  id: string;
  tenantId: string;
  userId: string;
  cloudId: string;
  siteName: string;
  siteUrl: string;
  isActive: boolean;
  scopes: string;
  updatedAt: string;
};

export function isAtlassianOAuthConfigured(): boolean {
  return Boolean(
    process.env.ATLASSIAN_CLIENT_ID?.trim() &&
      process.env.ATLASSIAN_CLIENT_SECRET?.trim() &&
      process.env.ATLASSIAN_REDIRECT_URI?.trim(),
  );
}

function getOAuthConfig(): OAuthConfig {
  const clientId = process.env.ATLASSIAN_CLIENT_ID?.trim();
  const clientSecret = process.env.ATLASSIAN_CLIENT_SECRET?.trim();
  const redirectUri = process.env.ATLASSIAN_REDIRECT_URI?.trim();
  if (!clientId || !clientSecret || !redirectUri) {
    throw new AppError(
      503,
      "Atlassian OAuth is not configured on the server. Set ATLASSIAN_CLIENT_ID, ATLASSIAN_CLIENT_SECRET, and ATLASSIAN_REDIRECT_URI.",
    );
  }
  return { clientId, clientSecret, redirectUri };
}

export async function beginAtlassianOAuth(userId: string, tenantId: string): Promise<string> {
  await ensureSchema();
  const config = getOAuthConfig();
  const state = randomToken(24);
  const codeVerifier = randomToken(32);
  const challenge = pkceChallenge(codeVerifier);
  const expiresAt = new Date(Date.now() + 10 * 60_000);

  await dbQuery(
    `INSERT INTO oauth_states (state, user_id, tenant_id, code_verifier, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [state, userId, tenantId, codeVerifier, expiresAt.toISOString()],
  );

  const params = new URLSearchParams({
    audience: "api.atlassian.com",
    client_id: config.clientId,
    scope: ATLASSIAN_SCOPES,
    redirect_uri: config.redirectUri,
    state,
    response_type: "code",
    prompt: "consent",
    code_challenge: challenge,
    code_challenge_method: "S256",
  });

  return `${ATLASSIAN_AUTH_URL}?${params.toString()}`;
}

export async function completeAtlassianOAuth(
  state: string,
  code: string,
  expectedUserId: string,
  expectedTenantId: string,
): Promise<StoredJiraConnection[]> {
  await ensureSchema();
  const config = getOAuthConfig();

  const stateRes = await dbQuery<{
    user_id: string;
    tenant_id: string;
    code_verifier: string;
    expires_at: string;
  }>(
    `DELETE FROM oauth_states
     WHERE state = $1 AND expires_at > NOW()
     RETURNING user_id, tenant_id, code_verifier, expires_at`,
    [state],
  );
  const stateRow = stateRes.rows[0];
  if (!stateRow || stateRow.user_id !== expectedUserId || stateRow.tenant_id !== expectedTenantId) {
    throw new AppError(400, "OAuth state is invalid or expired. Please try connecting Jira again.");
  }

  const tokenRes = await fetch(ATLASSIAN_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      redirect_uri: config.redirectUri,
      code_verifier: stateRow.code_verifier,
    }),
  });

  if (!tokenRes.ok) {
    throw new AppError(502, "Atlassian rejected the OAuth authorization code.");
  }

  const tokenPayload = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };
  if (!tokenPayload.access_token) {
    throw new AppError(502, "Atlassian did not return an access token.");
  }

  const resourcesRes = await fetch(ATLASSIAN_RESOURCES_URL, {
    headers: {
      Authorization: `Bearer ${tokenPayload.access_token}`,
      Accept: "application/json",
    },
  });
  if (!resourcesRes.ok) {
    throw new AppError(502, "Could not discover accessible Jira Cloud sites from Atlassian.");
  }
  const resources = (await resourcesRes.json()) as Array<{
    id?: string;
    name?: string;
    url?: string;
    scopes?: string[];
  }>;

  const jiraSites = resources.filter((r) => r.id && r.name && r.url);
  if (jiraSites.length === 0) {
    throw new AppError(404, "No accessible Jira Cloud sites were found for this Atlassian account.");
  }

  const accessEnc = encryptSecret(tokenPayload.access_token);
  const refreshEnc = tokenPayload.refresh_token ? encryptSecret(tokenPayload.refresh_token) : null;
  const expiresAt = tokenPayload.expires_in
    ? new Date(Date.now() + tokenPayload.expires_in * 1000).toISOString()
    : null;
  const scopeStr = tokenPayload.scope ?? ATLASSIAN_SCOPES;

  await dbQuery(
    `UPDATE jira_connections SET is_active = FALSE WHERE tenant_id = $1 AND user_id = $2`,
    [expectedTenantId, expectedUserId],
  );

  const saved: StoredJiraConnection[] = [];
  for (let i = 0; i < jiraSites.length; i += 1) {
    const site = jiraSites[i];
    const id = `jconn_${randomToken(10)}`;
    const isActive = i === 0;
    const res = await dbQuery<{
      id: string;
      tenant_id: string;
      user_id: string;
      cloud_id: string;
      site_name: string;
      site_url: string;
      is_active: boolean;
      scopes: string;
      updated_at: string;
    }>(
      `INSERT INTO jira_connections
         (id, tenant_id, user_id, cloud_id, site_name, site_url, access_token_enc, refresh_token_enc, token_expires_at, scopes, is_active, revoked_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULL, NOW())
       ON CONFLICT (tenant_id, user_id, cloud_id)
       DO UPDATE SET
         site_name = EXCLUDED.site_name,
         site_url = EXCLUDED.site_url,
         access_token_enc = EXCLUDED.access_token_enc,
         refresh_token_enc = COALESCE(EXCLUDED.refresh_token_enc, jira_connections.refresh_token_enc),
         token_expires_at = EXCLUDED.token_expires_at,
         scopes = EXCLUDED.scopes,
         is_active = EXCLUDED.is_active,
         revoked_at = NULL,
         updated_at = NOW()
       RETURNING id, tenant_id, user_id, cloud_id, site_name, site_url, is_active, scopes, updated_at`,
      [
        id,
        expectedTenantId,
        expectedUserId,
        site.id!,
        site.name!,
        site.url!.replace(/\/$/, ""),
        accessEnc,
        refreshEnc,
        expiresAt,
        scopeStr,
        isActive,
      ],
    );
    const row = res.rows[0];
    saved.push({
      id: row.id,
      tenantId: row.tenant_id,
      userId: row.user_id,
      cloudId: row.cloud_id,
      siteName: row.site_name,
      siteUrl: row.site_url,
      isActive: row.is_active,
      scopes: row.scopes,
      updatedAt: row.updated_at,
    });
  }

  return saved;
}

export async function listUserJiraConnections(
  tenantId: string,
  userId: string,
): Promise<StoredJiraConnection[]> {
  await ensureSchema();
  const res = await dbQuery<{
    id: string;
    tenant_id: string;
    user_id: string;
    cloud_id: string;
    site_name: string;
    site_url: string;
    is_active: boolean;
    scopes: string;
    updated_at: string;
  }>(
    `SELECT id, tenant_id, user_id, cloud_id, site_name, site_url, is_active, scopes, updated_at
     FROM jira_connections
     WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL
     ORDER BY is_active DESC, site_name ASC`,
    [tenantId, userId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    tenantId: r.tenant_id,
    userId: r.user_id,
    cloudId: r.cloud_id,
    siteName: r.site_name,
    siteUrl: r.site_url,
    isActive: r.is_active,
    scopes: r.scopes,
    updatedAt: r.updated_at,
  }));
}

export async function selectActiveJiraConnection(
  tenantId: string,
  userId: string,
  connectionId: string,
): Promise<StoredJiraConnection> {
  await ensureSchema();
  const check = await dbQuery<{ id: string }>(
    `SELECT id FROM jira_connections
     WHERE id = $1 AND tenant_id = $2 AND user_id = $3 AND revoked_at IS NULL`,
    [connectionId, tenantId, userId],
  );
  if (!check.rows[0]) {
    throw new AppError(404, "Jira site connection was not found for this account.");
  }
  await dbQuery(
    `UPDATE jira_connections SET is_active = (id = $1), updated_at = NOW()
     WHERE tenant_id = $2 AND user_id = $3 AND revoked_at IS NULL`,
    [connectionId, tenantId, userId],
  );
  const all = await listUserJiraConnections(tenantId, userId);
  const active = all.find((c) => c.id === connectionId);
  if (!active) throw new AppError(404, "Jira site connection was not found.");
  return active;
}

export async function disconnectJiraConnection(
  tenantId: string,
  userId: string,
  connectionId?: string,
): Promise<void> {
  await ensureSchema();
  if (connectionId) {
    await dbQuery(
      `UPDATE jira_connections
       SET is_active = FALSE, revoked_at = NOW(), access_token_enc = '', refresh_token_enc = NULL, updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2 AND user_id = $3`,
      [connectionId, tenantId, userId],
    );
  } else {
    await dbQuery(
      `UPDATE jira_connections
       SET is_active = FALSE, revoked_at = NOW(), access_token_enc = '', refresh_token_enc = NULL, updated_at = NOW()
       WHERE tenant_id = $1 AND user_id = $2`,
      [tenantId, userId],
    );
  }
}

export async function getActiveJiraBearerConfig(
  tenantId: string,
  userId: string,
): Promise<{
  connectionId: string;
  cloudId: string;
  siteName: string;
  siteUrl: string;
  apiBaseUrl: string;
  accessToken: string;
} | null> {
  await ensureSchema();
  const res = await dbQuery<{
    id: string;
    cloud_id: string;
    site_name: string;
    site_url: string;
    access_token_enc: string;
    refresh_token_enc: string | null;
    token_expires_at: string | null;
  }>(
    `SELECT id, cloud_id, site_name, site_url, access_token_enc, refresh_token_enc, token_expires_at
     FROM jira_connections
     WHERE tenant_id = $1 AND user_id = $2 AND is_active = TRUE AND revoked_at IS NULL
     LIMIT 1`,
    [tenantId, userId],
  );
  const row = res.rows[0];
  if (!row || !row.access_token_enc) return null;

  let accessToken = decryptSecret(row.access_token_enc);
  const expiresMs = row.token_expires_at ? new Date(row.token_expires_at).getTime() : null;
  const needsRefresh = expiresMs !== null && expiresMs - Date.now() < 120_000;

  if (needsRefresh && row.refresh_token_enc) {
    const refreshed = await refreshAtlassianToken(row.id, decryptSecret(row.refresh_token_enc));
    accessToken = refreshed;
  }

  return {
    connectionId: row.id,
    cloudId: row.cloud_id,
    siteName: row.site_name,
    siteUrl: row.site_url,
    apiBaseUrl: `https://api.atlassian.com/ex/jira/${encodeURIComponent(row.cloud_id)}`,
    accessToken,
  };
}

async function refreshAtlassianToken(connectionId: string, refreshToken: string): Promise<string> {
  const config = getOAuthConfig();
  const res = await fetch(ATLASSIAN_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      grant_type: "refresh_token",
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: refreshToken,
    }),
  });
  if (!res.ok) {
    await dbQuery(
      `UPDATE jira_connections SET is_active = FALSE, revoked_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [connectionId],
    );
    throw new AppError(401, "Your Jira connection expired. Please reconnect Jira.");
  }
  const payload = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!payload.access_token) {
    throw new AppError(401, "Atlassian did not return a refreshed access token. Reconnect Jira.");
  }
  const nextAccessEnc = encryptSecret(payload.access_token);
  const nextRefreshEnc = payload.refresh_token ? encryptSecret(payload.refresh_token) : null;
  const nextExpires = payload.expires_in
    ? new Date(Date.now() + payload.expires_in * 1000).toISOString()
    : null;

  await dbQuery(
    `UPDATE jira_connections
     SET access_token_enc = $1,
         refresh_token_enc = COALESCE($2, refresh_token_enc),
         token_expires_at = $3,
         updated_at = NOW()
     WHERE id = $4`,
    [nextAccessEnc, nextRefreshEnc, nextExpires, connectionId],
  );
  return payload.access_token;
}
