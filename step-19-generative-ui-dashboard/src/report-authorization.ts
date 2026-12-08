import { resolveTenant, TenantResolutionError } from "./tenant.ts";

export async function areReportActorsCurrentlyAuthorized(
  authDb: Parameters<typeof resolveTenant>[1],
  orgId: string,
  starterUserId: string,
  approverUserId: string,
): Promise<boolean> {
  try {
    const [starter, approver] = await Promise.all([
      resolveTenant({ sub: starterUserId, reference_id: orgId }, authDb),
      resolveTenant({ sub: approverUserId, reference_id: orgId }, authDb),
    ]);
    return starter.orgId === orgId && approver.orgId === orgId && approver.role === "admin";
  } catch (error) {
    if (error instanceof TenantResolutionError) return false;
    throw error;
  }
}
