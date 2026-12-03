export type TenantIdentity = {
  userId: string;
  organizationId: string;
  role: "member" | "admin";
};

export function personalCompanySlug(userId: string): string {
  const safeUserId = userId.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  return `personal-${safeUserId}`;
}

export async function resolveTenant(
  authDb: D1Database,
  userId: string,
): Promise<TenantIdentity | null> {
  const membership = await authDb
    .prepare(
      `SELECT member.organization_id, member.role
       FROM member
       JOIN organization ON organization.id = member.organization_id
       WHERE member.user_id = ?1 AND organization.slug = ?2
       LIMIT 1`,
    )
    .bind(userId, personalCompanySlug(userId))
    .first<{ organization_id: string; role: string }>();

  if (!membership) return null;
  const roles = membership.role.split(",");
  const role = roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
  return { userId, organizationId: membership.organization_id, role };
}
