import { dbQuery } from "@/db/pool";
import { STARTER_ROLE_TEMPLATES } from "@/lib/permissions";
import { WORKFLOWS } from "@/workflows/normal.workflow";

let schemaPromise: Promise<void> | null = null;

export function ensureSchema(): Promise<void> {
  if (!schemaPromise) {
    schemaPromise = runMigrations().catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  return schemaPromise;
}

async function runMigrations(): Promise<void> {
  await dbQuery(`
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      timezone TEXT NOT NULL DEFAULT 'UTC',
      worklog_start_time TEXT NOT NULL DEFAULT '09:00:00',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      is_platform_admin BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS tenant_roles (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      name TEXT NOT NULL,
      permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
      is_default BOOLEAN NOT NULL DEFAULT FALSE,
      disabled BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (tenant_id, key)
    );

    CREATE TABLE IF NOT EXISTS tenant_memberships (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role_id TEXT NOT NULL REFERENCES tenant_roles(id),
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (tenant_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS oauth_states (
      state TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      code_verifier TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS jira_connections (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      cloud_id TEXT NOT NULL,
      site_name TEXT NOT NULL,
      site_url TEXT NOT NULL,
      access_token_enc TEXT NOT NULL,
      refresh_token_enc TEXT,
      token_expires_at TIMESTAMPTZ,
      scopes TEXT NOT NULL DEFAULT '',
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      revoked_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (tenant_id, user_id, cloud_id)
    );

    CREATE TABLE IF NOT EXISTS tenant_jira_contexts (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      connection_id TEXT NOT NULL REFERENCES jira_connections(id) ON DELETE CASCADE,
      project_key TEXT NOT NULL,
      board_id TEXT,
      board_name TEXT,
      is_default BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (tenant_id, connection_id, project_key)
    );

    CREATE TABLE IF NOT EXISTS workflow_presets (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      label TEXT NOT NULL,
      allowed_start_statuses JSONB NOT NULL DEFAULT '[]'::jsonb,
      target_statuses JSONB NOT NULL DEFAULT '[]'::jsonb,
      allowed_role_keys JSONB NOT NULL DEFAULT '["developer","qa","team_lead","project_admin"]'::jsonb,
      is_stale BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (tenant_id, key)
    );

    CREATE TABLE IF NOT EXISTS saved_views (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      owner_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      filters JSONB NOT NULL DEFAULT '{}'::jsonb,
      is_shared BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      issue_key TEXT,
      outcome TEXT NOT NULL,
      error_summary TEXT,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS traffic_events (
      id TEXT PRIMARY KEY,
      tenant_id TEXT REFERENCES tenants(id) ON DELETE SET NULL,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      path TEXT NOT NULL,
      method TEXT NOT NULL,
      status_code INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      country TEXT,
      region TEXT,
      city TEXT,
      timezone TEXT,
      user_agent TEXT,
      ip_hash TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_memberships_user ON tenant_memberships(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_jira_conn_tenant_user ON jira_connections(tenant_id, user_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_activity_tenant_time ON activity_logs(tenant_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_activity_tenant_issue ON activity_logs(tenant_id, issue_key);
    CREATE INDEX IF NOT EXISTS idx_traffic_created ON traffic_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_traffic_country ON traffic_events(country, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_traffic_tenant ON traffic_events(tenant_id, created_at DESC);

    ALTER TABLE workflow_presets ADD COLUMN IF NOT EXISTS project_key TEXT;
    ALTER TABLE workflow_presets ADD COLUMN IF NOT EXISTS issue_types JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE workflow_presets ADD COLUMN IF NOT EXISTS allowed_target_statuses JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE workflow_presets ADD COLUMN IF NOT EXISTS requires_approval BOOLEAN NOT NULL DEFAULT FALSE;

    CREATE TABLE IF NOT EXISTS support_tickets (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_email TEXT NOT NULL,
      subject TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'general',
      status TEXT NOT NULL DEFAULT 'open',
      context_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS support_messages (
      id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
      sender_type TEXT NOT NULL,
      sender_label TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_support_tickets_tenant ON support_tickets(tenant_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_support_tickets_status ON support_tickets(status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_support_messages_ticket ON support_messages(ticket_id, created_at ASC);
  `);

  await seedPactapTenant();
}

export async function seedStarterRolesForTenant(tenantId: string): Promise<void> {
  for (const role of STARTER_ROLE_TEMPLATES) {
    await dbQuery(
      `INSERT INTO tenant_roles (id, tenant_id, key, name, permissions, is_default)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)
       ON CONFLICT (tenant_id, key) DO NOTHING`,
      [
        `role_${tenantId}_${role.key}`,
        tenantId,
        role.key,
        role.name,
        JSON.stringify(role.permissions),
        role.isDefault,
      ],
    );
  }
}

async function seedPactapTenant(): Promise<void> {
  const tenantId = "tenant_pactap";
  await dbQuery(
    `INSERT INTO tenants (id, slug, name, timezone, worklog_start_time)
     VALUES ($1, 'pactap', 'Pactap', 'Asia/Kolkata', '09:00:00')
     ON CONFLICT (slug) DO NOTHING`,
    [tenantId],
  );
  await seedStarterRolesForTenant(tenantId);

  const presets = [
    {
      key: "NORMAL",
      label: WORKFLOWS.NORMAL.label,
      starts: [WORKFLOWS.NORMAL.statuses[0]],
      sequence: WORKFLOWS.NORMAL.statuses,
    },
    {
      key: "REOPEN",
      label: WORKFLOWS.REOPEN.label,
      starts: [WORKFLOWS.REOPEN.statuses[0]],
      sequence: WORKFLOWS.REOPEN.statuses,
    },
    {
      key: "BUG_LOGGED",
      label: WORKFLOWS.BUG_LOGGED.label,
      starts: [WORKFLOWS.BUG_LOGGED.statuses[0]],
      sequence: WORKFLOWS.BUG_LOGGED.statuses,
    },
  ];

  for (const preset of presets) {
    await dbQuery(
      `INSERT INTO workflow_presets (id, tenant_id, key, label, allowed_start_statuses, target_statuses)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
       ON CONFLICT (tenant_id, key) DO NOTHING`,
      [
        `preset_${tenantId}_${preset.key.toLowerCase()}`,
        tenantId,
        preset.key,
        preset.label,
        JSON.stringify(preset.starts),
        JSON.stringify(preset.sequence),
      ],
    );
  }
}
