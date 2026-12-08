import assert from "node:assert/strict";
import { test } from "node:test";
import { areReportActorsCurrentlyAuthorized } from "../src/report-authorization.ts";

function membershipDb(currentMemberships) {
  return {
    prepare() {
      return {
        bind(userId, orgId) {
          return {
            async first() {
              const role = currentMemberships.get(`${orgId}:${userId}`);
              return role ? {
                orgId, orgName: "Test Company", role, tier: "shared", databaseBindingName: "SHARED_DB",
              } : null;
            },
            async all() { return { results: [] }; },
          };
        },
      };
    },
  };
}

test("a background publisher refuses after starter removal or approver demotion", async () => {
  const members = new Map([["org-a:starter", "member"], ["org-a:approver", "admin"]]);
  assert.equal(await areReportActorsCurrentlyAuthorized(membershipDb(members), "org-a", "starter", "approver"), true);

  members.delete("org-a:starter");
  assert.equal(await areReportActorsCurrentlyAuthorized(membershipDb(members), "org-a", "starter", "approver"), false);
  members.set("org-a:starter", "member");

  members.set("org-a:approver", "member");
  assert.equal(await areReportActorsCurrentlyAuthorized(membershipDb(members), "org-a", "starter", "approver"), false);
});
