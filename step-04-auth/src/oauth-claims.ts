export function selectedOrganizationClaim(referenceId: string | undefined) {
  return referenceId ? { reference_id: referenceId } : {};
}
