import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";

export const ISSUER = "https://learn-mcp-step-05.step-01-hello-world.workers.dev";
export const MCP_RESOURCE = `${ISSUER}/mcp`;

export type AuthEnv = {
  AUTH_DB: D1Database;
  BETTER_AUTH_SECRET: string;
};

export function personalCompanySlug(userId: string): string {
  const safeUserId = userId.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  return `personal-${safeUserId}`;
}

// Limit CIMD lookups to the two client hosts used by this course. Redirects are
// disabled so a client document cannot redirect the fetch to another origin.
async function fetchClientMetadataResource(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const target = new URL(input instanceof Request ? input.url : input.toString());
  const allowedHosts = new Set(["claude.ai", "chatgpt.com"]);
  if (
    target.protocol !== "https:" ||
    target.port !== "" ||
    target.username !== "" ||
    target.password !== "" ||
    !allowedHosts.has(target.hostname)
  ) {
    throw new Error("CIMD fetch is limited to HTTPS metadata on Claude and ChatGPT hosts.");
  }

  return fetch(new Request(target, { ...init, redirect: "manual" }));
}

export function createAuth(env: AuthEnv) {
  let ensurePersonalCompany: (user: { id: string; name: string }) => Promise<void> = async () => {};
  const auth = betterAuth({
    database: env.AUTH_DB,
    baseURL: ISSUER,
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
      // Use a fresh ES256 key so token signing does not depend on the existing
      // EdDSA private key, which is encrypted with a different auth secret.
      jwt({
        disableSettingJwtHeader: true,
        jwks: { keyPairConfig: { alg: "ES256" } },
      }),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: MCP_RESOURCE,
        resources: [{ identifier: MCP_RESOURCE, signingAlgorithm: "ES256" }],
        resourceSeedMode: "merge",
        scopes: ["openid", "profile", "email", "offline_access", "mcp"],
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        clientRegistrationDefaultScopes: ["openid", "profile", "email", "offline_access", "mcp"],
        // The selected company becomes the verified access token's tenant.
        customAccessTokenClaims: ({ referenceId }) => referenceId ? { reference_id: referenceId } : {},
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ session, isContinuation }) => {
            const organizations = await env.AUTH_DB
              .prepare("SELECT organization.id FROM organization JOIN member ON member.organizationId = organization.id WHERE member.userId = ?1")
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
              .prepare("SELECT 1 AS active FROM member WHERE userId = ?1 AND organizationId = ?2 LIMIT 1")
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
    const existing = await env.AUTH_DB
      .prepare("SELECT id FROM organization WHERE slug = ?1 LIMIT 1")
      .bind(slug)
      .first<{ id: string }>();
    if (existing) return;

    // The organization plugin also creates the creator's admin membership.
    await auth.api.createOrganization({
      body: {
        userId: user.id,
        name: `${user.name}'s company`,
        slug,
      },
    });
  };

  return auth;
}
