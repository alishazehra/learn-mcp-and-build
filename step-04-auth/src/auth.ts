import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import type { D1Database } from "@cloudflare/workers-types";
import { fetchClientMetadataResource } from "./cimd-transport";
import { selectedOrganizationClaim } from "./oauth-claims";

export const ISSUER = "https://learn-mcp-step-04.step-01-hello-world.workers.dev";
export const MCP_RESOURCE = `${ISSUER}/mcp`;

export type AuthEnv = {
  AUTH_DB: D1Database;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL?: string;
};

export function mcpResource(env: Pick<AuthEnv, "BETTER_AUTH_URL">): string {
  return `${(env.BETTER_AUTH_URL ?? ISSUER).replace(/\/$/, "")}/mcp`;
}

export function personalCompanySlug(userId: string): string {
  const safeUserId = userId.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  return `personal-${safeUserId}`;
}

export function createAuth(env: AuthEnv) {
  let ensurePersonalCompany: (user: { id: string; name: string }) => Promise<void> = async () => {};
  const auth = betterAuth({
    database: env.AUTH_DB,
    baseURL: env.BETTER_AUTH_URL ?? ISSUER,
    basePath: "/",
    secret: env.BETTER_AUTH_SECRET,
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
    },
    // MCP access tokens are issued by /oauth2/token; the JWT plugin's /token
    // endpoint and browser-session JWT header must stay disabled.
    disabledPaths: ["/token"],
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: mcpResource(env),
        scopes: ["openid", "profile", "email", "offline_access", "mcp"],
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        clientRegistrationDefaultScopes: ["openid", "profile", "email", "offline_access", "mcp"],
        grantTypes: ["authorization_code", "refresh_token"],
        // Better Auth 1.7 persists consent reference IDs but does not put one
        // in JWT access tokens unless this claim is explicitly added.
        customAccessTokenClaims: ({ referenceId }) => selectedOrganizationClaim(referenceId),
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ session, isContinuation }) => {
            const organizations = await env.AUTH_DB
              .prepare("SELECT organization.id FROM organization JOIN member ON member.organization_id = organization.id WHERE member.user_id = ?1")
              .bind(session.userId)
              .all<{ id: string }>();
            const activeCompanyIsCurrentMember = organizations.results.some(
              (company) => company.id === session.activeOrganizationId,
            );
            if (!activeCompanyIsCurrentMember) return true;
            return !isContinuation && organizations.results.length > 1;
          },
          consentReferenceId: async ({ session }) => {
            const organizationId = session.activeOrganizationId;
            if (typeof organizationId !== "string") {
              throw new Error("Select a company before authorizing this connector.");
            }
            const membership = await env.AUTH_DB
              .prepare("SELECT 1 AS active FROM member WHERE user_id = ?1 AND organization_id = ?2 LIMIT 1")
              .bind(session.userId, organizationId)
              .first<{ active: number }>();
            if (!membership) {
              throw new Error("The selected company is no longer available to this user.");
            }
            return organizationId;
          },
        },
      }),
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
      organization({ creatorRole: "admin" }),
    ],
    hooks: {
      after: createAuthMiddleware(async (context) => {
        if (context.path !== "/sign-up/email" && context.path !== "/sign-in/email") return;

        const user = context.context.newSession?.user;
        if (user) await ensurePersonalCompany({ id: user.id, name: user.name });
      }),
    },
  });

  ensurePersonalCompany = async (user) => {
    const slug = personalCompanySlug(user.id);
    const existing = await env.AUTH_DB.prepare(
      "SELECT organization.id FROM organization JOIN member ON member.organization_id = organization.id WHERE member.user_id = ?1 LIMIT 1",
    ).bind(user.id).first<{ id: string }>();
    if (existing) return;

    // Persist the personal company and its creator membership together.
    const organizationId = crypto.randomUUID();
    const now = Date.now();
    await env.AUTH_DB.batch([
      env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?1, ?2, ?3, ?4)")
        .bind(organizationId, `${user.name}'s company`, slug, now),
      env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'admin', ?4)")
        .bind(crypto.randomUUID(), organizationId, user.id, now),
    ]);
  };

  return auth;
}
