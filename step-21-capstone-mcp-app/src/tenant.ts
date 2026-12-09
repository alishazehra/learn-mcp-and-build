export type TenantRole = "member" | "admin";
export type TenantTier = "shared" | "dedicated";
export type TenantPlan = "shared" | "enterprise";

export type TenantContext = Readonly<{
  orgId: string;
  orgName: string;
  userId: string;
  sessionId?: string;
  role: TenantRole;
  tier: TenantTier;
  plan: TenantPlan;
  databaseMode: TenantTier;
  databaseBindingName: TenantDatabaseBindingName;
}>;

export type TenantDatabaseBindingName = "SHARED_DB" | "ENTERPRISE_DB";

export type TenantEnvelope = Readonly<{
  orgId: string;
  userId: string;
  requestId: string;
}>;

export type VerifiedMcpClaims = {
  sub?: unknown;
  reference_id?: unknown;
  sid?: unknown;
};

type MembershipDatabase = {
  prepare(query: string): {
    bind(...values: string[]): {
      first<T>(): Promise<T | null>;
      all<T>(): Promise<{ results: T[] }>;
      run(): Promise<{ meta?: { changes?: number } }>;
    };
  };
};

export class TenantResolutionError extends Error {
  readonly reason: "user_identity_missing" | "company_reference_missing" | "company_membership_missing" | "company_role_invalid" | "company_tier_invalid";

  constructor(reason: TenantResolutionError["reason"]) {
    super(reason);
    this.name = "TenantResolutionError";
    this.reason = reason;
  }
}

function roleFromMembership(value: string): TenantRole {
  const roles = value.split(",").map((role) => role.trim());
  // Stockroom Inventory calls them manager and staff; they map to the
  // Bootcamp's admin and member so every existing role check keeps working.
  if (roles.includes("admin") || roles.includes("owner") || roles.includes("manager")) return "admin";
  if (roles.includes("member") || roles.includes("staff")) return "member";
  throw new TenantResolutionError("company_role_invalid");
}

/**
 * Call only with claims supplied by requireMcpAuth after token verification.
 * User and organization IDs are taken from those claims; the current role is
 * always read from D1 so membership removal and demotion take effect at once.
 */
export async function resolveTenant(
  claims: VerifiedMcpClaims,
  authDb: MembershipDatabase,
): Promise<TenantContext> {
  if (typeof claims.sub !== "string" || claims.sub.trim().length === 0) {
    throw new TenantResolutionError("user_identity_missing");
  }
  if (typeof claims.reference_id !== "string" || claims.reference_id.trim().length === 0) {
    throw new TenantResolutionError("company_reference_missing");
  }

  const userId = claims.sub;
  const sessionId = typeof claims.sid === "string" && claims.sid.trim().length > 0 ? claims.sid : undefined;
  // The verified access token fixes the company context. A browser session's
  // active company may change after token issuance and must not retarget it.
  const selectedOrgId = claims.reference_id;
  const membershipQuery = (organizationColumn: "organization_id" | "organizationId", userColumn: "user_id" | "userId") =>
    `SELECT member.${organizationColumn} AS orgId, organization.name AS orgName, member.role AS role,
            tenants.tier AS tier, tenants.database_binding_name AS databaseBindingName
     FROM member JOIN organization ON organization.id = member.${organizationColumn}
     JOIN tenants ON tenants.org_id = member.${organizationColumn}
     WHERE member.${userColumn} = ?1 AND member.${organizationColumn} = ?2 LIMIT 1`;
  const membershipType = { orgId: "", orgName: "", role: "", tier: "", databaseBindingName: "" };
  let membership;
  try {
    membership = await authDb.prepare(membershipQuery("organization_id", "user_id"))
      .bind(userId, selectedOrgId).first<typeof membershipType>();
  } catch (error) {
    // Production Better Auth tables may predate the snake_case migration naming.
    if (!(error instanceof Error) || !/no such column:\s*member\.(?:organization_id|user_id)/i.test(error.message)) throw error;
    membership = await authDb.prepare(membershipQuery("organizationId", "userId"))
      .bind(userId, selectedOrgId).first<typeof membershipType>();
  }

  if (!membership) throw new TenantResolutionError("company_membership_missing");

  if ((membership.tier !== "shared" && membership.tier !== "dedicated") ||
      (membership.tier === "shared" && membership.databaseBindingName !== "SHARED_DB") ||
      (membership.tier === "dedicated" && membership.databaseBindingName !== "ENTERPRISE_DB")) {
    throw new TenantResolutionError("company_tier_invalid");
  }

  return Object.freeze({
    orgId: membership.orgId,
    orgName: membership.orgName,
    userId,
    sessionId,
    role: roleFromMembership(membership.role),
    tier: membership.tier,
    plan: membership.tier === "dedicated" ? "enterprise" : "shared",
    databaseMode: membership.tier,
    databaseBindingName: membership.databaseBindingName as TenantDatabaseBindingName,
  });
}

export async function switchCompanyForSession(
  userId: string,
  sessionId: string | undefined,
  requestedOrg: string,
  authDb: MembershipDatabase,
) {
  if (!sessionId) throw new Error("This connection has no switchable login session. Reconnect Claude and try again.");
  const query = `SELECT organization.id AS orgId, organization.name AS orgName, member.role AS role,
                        tenants.tier AS tier, tenants.database_binding_name AS databaseBindingName
                 FROM member JOIN organization ON organization.id = member.organizationId
                 JOIN tenants ON tenants.org_id = organization.id
                 WHERE member.userId = ?1 AND (organization.id = ?2 OR LOWER(organization.name) = LOWER(?2))
                 ORDER BY organization.id`;
  const matches = (await authDb.prepare(query).bind(userId, requestedOrg).all<{
    orgId: string; orgName: string; role: string; tier: string; databaseBindingName: string;
  }>()).results;
  if (matches.length === 0) throw new Error("No company with that ID or name is available to this user.");
  if (matches.length > 1) throw new Error("More than one company has that name; use its organization ID.");
  const selected = matches[0];
  if ((selected.tier !== "shared" && selected.tier !== "dedicated") ||
      (selected.tier === "shared" && selected.databaseBindingName !== "SHARED_DB") ||
      (selected.tier === "dedicated" && selected.databaseBindingName !== "ENTERPRISE_DB")) {
    throw new TenantResolutionError("company_tier_invalid");
  }
  const update = await authDb.prepare(
    `UPDATE session SET activeOrganizationId = ?1
     WHERE id = ?2 AND userId = ?3
       AND EXISTS (SELECT 1 FROM member WHERE organizationId = ?1 AND userId = ?3)`,
  ).bind(selected.orgId, sessionId, userId).run();
  if (update.meta?.changes !== 1) throw new Error("The login session expired or company membership changed. Reconnect and try again.");
  return {
    orgId: selected.orgId,
    orgName: selected.orgName,
    role: roleFromMembership(selected.role),
    plan: selected.tier === "dedicated" ? "enterprise" as const : "shared" as const,
    databaseMode: selected.tier,
  };
}

export function activeCompanyDetails(context: TenantContext) {
  return {
    orgId: context.orgId,
    orgName: context.orgName,
    role: context.role,
    plan: context.plan,
    databaseMode: context.databaseMode,
  } as const;
}

export async function listOrganizationsForUser(userId: string, authDb: MembershipDatabase) {
  const membershipQuery = (organizationColumn: "organization_id" | "organizationId", userColumn: "user_id" | "userId") =>
    `SELECT organization.id AS orgId, organization.name AS orgName, member.role AS role,
            tenants.tier AS tier, tenants.database_binding_name AS databaseBindingName
     FROM member JOIN organization ON organization.id = member.${organizationColumn}
     JOIN tenants ON tenants.org_id = member.${organizationColumn}
     WHERE member.${userColumn} = ?1 ORDER BY organization.name, organization.id`;
  const membershipType = { orgId: "", orgName: "", role: "", tier: "", databaseBindingName: "" };
  let rows: typeof membershipType[];
  try {
    rows = (await authDb.prepare(membershipQuery("organization_id", "user_id")).bind(userId).all<typeof membershipType>()).results;
  } catch (error) {
    if (!(error instanceof Error) || !/no such column:\s*member\.(?:organization_id|user_id)/i.test(error.message)) throw error;
    rows = (await authDb.prepare(membershipQuery("organizationId", "userId")).bind(userId).all<typeof membershipType>()).results;
  }

  return rows.map((membership) => {
    if ((membership.tier !== "shared" && membership.tier !== "dedicated") ||
        (membership.tier === "shared" && membership.databaseBindingName !== "SHARED_DB") ||
        (membership.tier === "dedicated" && membership.databaseBindingName !== "ENTERPRISE_DB")) {
      throw new TenantResolutionError("company_tier_invalid");
    }
    return {
      orgId: membership.orgId,
      orgName: membership.orgName,
      role: roleFromMembership(membership.role),
      plan: membership.tier === "dedicated" ? "enterprise" as const : "shared" as const,
      databaseMode: membership.tier,
    };
  });
}

export async function resolveTenantOrForbidden(
  claims: VerifiedMcpClaims,
  authDb: MembershipDatabase,
): Promise<{ tenant: TenantContext; response?: never } | { tenant?: never; response: Response; reason: TenantResolutionError["reason"] }> {
  try {
    return { tenant: await resolveTenant(claims, authDb) };
  } catch (error) {
    if (!(error instanceof TenantResolutionError)) throw error;
    return {
      response: Response.json({ error: "No current membership exists in the selected company." }, { status: 403 }),
      reason: error.reason,
    };
  }
}

export function hasTenantRole(context: TenantContext, required: TenantRole): boolean {
  return required === "member" || context.role === "admin";
}

function keyPart(value: string | number): string {
  const part = String(value);
  if (part.length === 0) throw new Error("Tenant key parts must not be empty.");
  return encodeURIComponent(part);
}

export function tenantKey(context: TenantContext, ...parts: readonly (string | number)[]): string {
  if (parts.length === 0) throw new Error("Tenant keys need at least one resource part.");
  return ["org", keyPart(context.orgId), ...parts.map(keyPart)].join(":");
}

export function tenantObjectName(context: TenantContext): string {
  return tenantKey(context, "user", context.userId);
}

/** Company-wide Durable Object name for billing usage, never per user. */
export function companyUsageName(orgId: string): string {
  if (!orgId) throw new Error("Verified company ID is required.");
  return `org:${encodeURIComponent(orgId)}`;
}

/** Tenant-scoped storage key for caches and other per-company values. */
export function companyScopedKey(orgId: string, ...parts: string[]): string {
  if (!orgId) throw new Error("Verified company ID is required.");
  if (parts.length === 0) throw new Error("Company keys need at least one resource part.");
  return ["org", encodeURIComponent(orgId), ...parts.map((part) => encodeURIComponent(part))].join(":");
}

export function createTenantEnvelope(context: TenantContext, requestId = crypto.randomUUID()): TenantEnvelope {
  if (requestId.length === 0) throw new Error("Tenant envelope requestId must not be empty.");
  return Object.freeze({ orgId: context.orgId, userId: context.userId, requestId });
}
