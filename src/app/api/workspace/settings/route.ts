import { connection } from "next/server";
import { dbQuery } from "@/db/pool";
import { ensureSchema } from "@/db/schema";
import { randomToken } from "@/lib/crypto";
import { AppError, errorResponse, readJsonBody } from "@/lib/errors";
import { assertCapability, CAPABILITIES, sanitizeCapabilities } from "@/lib/permissions";
import { assertSameOrigin, requireAuth } from "@/lib/session";
import { assertValidStartTime, assertValidTimeZone } from "@/lib/time";
import { recordActivity } from "@/services/activity.service";

export async function GET() {
  await connection();
  try {
    const auth = await requireAuth();
    await ensureSchema();

    const [rolesRes, presetsRes, viewsRes] = await Promise.all([
      dbQuery<{
        id: string;
        key: string;
        name: string;
        permissions: string[];
        is_default: boolean;
        disabled: boolean;
      }>(
        `SELECT id, key, name, permissions, is_default, disabled
         FROM tenant_roles WHERE tenant_id = $1 ORDER BY is_default DESC, name ASC`,
        [auth.tenant.id],
      ),
      dbQuery<{
        id: string;
        key: string;
        label: string;
        project_key: string | null;
        issue_types: string[];
        allowed_start_statuses: string[];
        target_statuses: string[];
        allowed_target_statuses: string[];
        allowed_role_keys: string[];
        requires_approval: boolean;
        is_stale: boolean;
      }>(
        `SELECT id, key, label, project_key, issue_types, allowed_start_statuses, target_statuses,
                allowed_target_statuses, allowed_role_keys, requires_approval, is_stale
         FROM workflow_presets WHERE tenant_id = $1 ORDER BY label ASC`,
        [auth.tenant.id],
      ),
      dbQuery<{
        id: string;
        name: string;
        filters: Record<string, unknown>;
        is_shared: boolean;
        owner_user_id: string | null;
      }>(
        `SELECT id, name, filters, is_shared, owner_user_id
         FROM saved_views
         WHERE tenant_id = $1 AND (is_shared = TRUE OR owner_user_id = $2)
         ORDER BY created_at DESC`,
        [auth.tenant.id, auth.user.id],
      ),
    ]);

    return Response.json({
      tenant: auth.tenant,
      capabilities: CAPABILITIES,
      roles: rolesRes.rows,
      presets: presetsRes.rows,
      savedViews: viewsRes.rows,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  await connection();
  try {
    assertSameOrigin(request);
    const auth = await requireAuth();
    await ensureSchema();
    const body = (await readJsonBody(request)) as Record<string, unknown>;
    const type = typeof body.type === "string" ? body.type : "";

    if (type === "tenant") {
      assertCapability(auth.permissions, "manage_roles_settings");
      const timezone = typeof body.timezone === "string" ? body.timezone.trim() : auth.tenant.timezone;
      const worklogStartTime =
        typeof body.worklogStartTime === "string" ? body.worklogStartTime.trim() : auth.tenant.worklogStartTime;
      assertValidTimeZone(timezone);
      assertValidStartTime(worklogStartTime);
      await dbQuery(
        `UPDATE tenants SET timezone = $1, worklog_start_time = $2 WHERE id = $3`,
        [timezone, worklogStartTime, auth.tenant.id],
      );
      await recordActivity({
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: "tenant.settings_updated",
        outcome: "success",
        metadata: { timezone, worklogStartTime },
      });
      return Response.json({ success: true });
    }

    if (type === "role") {
      assertCapability(auth.permissions, "manage_roles_settings");
      const key = typeof body.key === "string" ? body.key.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_") : "";
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!key || !name) throw new AppError(400, "Role key and name are required.");
      const permissions = sanitizeCapabilities(body.permissions);
      const disabled = body.disabled === true;
      await dbQuery(
        `INSERT INTO tenant_roles (id, tenant_id, key, name, permissions, disabled)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)
         ON CONFLICT (tenant_id, key)
         DO UPDATE SET name = EXCLUDED.name, permissions = EXCLUDED.permissions, disabled = EXCLUDED.disabled`,
        [`role_${auth.tenant.id}_${key}`, auth.tenant.id, key, name, JSON.stringify(permissions), disabled],
      );
      await recordActivity({
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: "role.updated",
        outcome: "success",
        metadata: { key, name, permissionsCount: permissions.length, disabled },
      });
      return Response.json({ success: true });
    }

    if (type === "preset") {
      assertCapability(auth.permissions, "manage_workflow_presets");
      const key = typeof body.key === "string" ? body.key.trim().toUpperCase().replace(/[^A-Z0-9_]+/g, "_") : "";
      const label = typeof body.label === "string" ? body.label.trim() : "";
      const statuses = Array.isArray(body.statuses)
        ? body.statuses.filter((s): s is string => typeof s === "string" && s.trim().length > 0).map((s) => s.trim())
        : [];
      if (!key || !label || statuses.length === 0) {
        throw new AppError(400, "Preset key, label, and at least one status are required.");
      }
      const allowedRoleKeys = Array.isArray(body.allowedRoleKeys)
        ? body.allowedRoleKeys.filter((r): r is string => typeof r === "string")
        : ["developer", "qa", "team_lead", "project_admin"];
      const projectKey =
        typeof body.projectKey === "string" && body.projectKey.trim()
          ? body.projectKey.trim().toUpperCase()
          : null;
      const issueTypes = Array.isArray(body.issueTypes)
        ? body.issueTypes.filter((t): t is string => typeof t === "string" && t.trim().length > 0).map((t) => t.trim())
        : [];
      const allowedTargetStatuses = Array.isArray(body.allowedTargetStatuses)
        ? body.allowedTargetStatuses.filter((s): s is string => typeof s === "string" && s.trim().length > 0).map((s) => s.trim())
        : [];
      const requiresApproval = body.requiresApproval === true;

      await dbQuery(
        `INSERT INTO workflow_presets
           (id, tenant_id, key, label, project_key, issue_types, allowed_start_statuses, target_statuses, allowed_target_statuses, allowed_role_keys, requires_approval, is_stale, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11, FALSE, NOW())
         ON CONFLICT (tenant_id, key)
         DO UPDATE SET label = EXCLUDED.label, project_key = EXCLUDED.project_key, issue_types = EXCLUDED.issue_types,
           allowed_start_statuses = EXCLUDED.allowed_start_statuses, target_statuses = EXCLUDED.target_statuses,
           allowed_target_statuses = EXCLUDED.allowed_target_statuses, allowed_role_keys = EXCLUDED.allowed_role_keys,
           requires_approval = EXCLUDED.requires_approval, is_stale = FALSE, updated_at = NOW()`,
        [
          `preset_${auth.tenant.id}_${key.toLowerCase()}`,
          auth.tenant.id,
          key,
          label,
          projectKey,
          JSON.stringify(issueTypes),
          JSON.stringify([statuses[0]]),
          JSON.stringify(statuses),
          JSON.stringify(allowedTargetStatuses),
          JSON.stringify(allowedRoleKeys),
          requiresApproval,
        ],
      );
      await recordActivity({
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: "workflow_preset.updated",
        outcome: "success",
        metadata: { key, label, stepCount: statuses.length },
      });
      return Response.json({ success: true });
    }

    if (type === "saved_view") {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name) throw new AppError(400, "Saved view name is required.");
      const isShared = body.isShared === true;
      if (isShared) assertCapability(auth.permissions, "manage_roles_settings");
      const filters = body.filters && typeof body.filters === "object" ? body.filters : {};
      await dbQuery(
        `INSERT INTO saved_views (id, tenant_id, owner_user_id, name, filters, is_shared)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
        [`view_${randomToken(8)}`, auth.tenant.id, auth.user.id, name, JSON.stringify(filters), isShared],
      );
      return Response.json({ success: true });
    }

    throw new AppError(400, "Unsupported settings update type.");
  } catch (error) {
    return errorResponse(error);
  }
}
