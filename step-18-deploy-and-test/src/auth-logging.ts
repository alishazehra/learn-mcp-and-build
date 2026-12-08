const knownOAuthErrors = new Set([
  "access_denied",
  "invalid_client",
  "invalid_grant",
  "invalid_request",
  "invalid_scope",
  "invalid_target",
  "server_error",
  "temporarily_unavailable",
  "unauthorized_client",
  "unsupported_grant_type",
]);

const oauthPaths = new Map([
  ["/oauth2/authorize", "authorize"],
  ["/oauth2/consent", "consent"],
  ["/oauth2/continue", "authorization_continue"],
  ["/oauth2/register", "client_registration"],
  ["/oauth2/token", "token"],
  ["/sign-in/email", "sign_in"],
  ["/sign-up/email", "sign_up"],
  ["/consent", "consent_page"],
  ["/select-company", "company_selection"],
]);

type SafeOAuthRequest = {
  path: string;
  stage: string;
  grantType?: "authorization_code" | "refresh_token" | "client_credentials" | "other";
  requestedScopeNames: string[];
};

type SafeOAuthResponse = {
  oauthErrorCode: string | null;
  grantedScopeNames: string[];
};

type AuthLog = (record: Record<string, unknown>) => void;

function scopeNames(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return [...new Set(value.trim().split(/\s+/).filter((name) => /^[A-Za-z0-9:_-]{1,64}$/.test(name)))].slice(0, 32);
}

function safeOAuthError(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return knownOAuthErrors.has(value) ? value : "other";
}

function authorizationQueryScope(search: string): string[] {
  const parameters = new URLSearchParams(search);
  const scope = parameters.get("scope");
  if (scope) return scopeNames(scope);
  const signedQuery = parameters.get("oauth_query");
  return signedQuery ? scopeNames(new URLSearchParams(signedQuery).get("scope")) : [];
}

async function requestMetadata(request: Request, path: string, stage: string): Promise<SafeOAuthRequest> {
  const url = new URL(request.url);
  let requestedScopeNames = authorizationQueryScope(url.search);
  let grantType: SafeOAuthRequest["grantType"];
  let normalizedStage = stage;

  if (request.method === "POST" && (stage === "token" || stage === "consent")) {
    const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    try {
      if (contentType === "application/x-www-form-urlencoded") {
        const body = new URLSearchParams(await request.clone().text());
        if (stage === "token") {
          const requestedGrant = body.get("grant_type");
          grantType = requestedGrant === "authorization_code" || requestedGrant === "refresh_token" || requestedGrant === "client_credentials"
            ? requestedGrant
            : "other";
          normalizedStage = requestedGrant === "refresh_token" ? "refresh" : "token_exchange";
          requestedScopeNames = scopeNames(body.get("scope"));
        }
      } else if (contentType === "application/json") {
        const body: unknown = await request.clone().json();
        if (typeof body === "object" && body !== null && !Array.isArray(body)) {
          const record = body as Record<string, unknown>;
          if (typeof record.scope === "string") requestedScopeNames = scopeNames(record.scope);
          if (typeof record.oauth_query === "string") {
            requestedScopeNames = scopeNames(new URLSearchParams(record.oauth_query).get("scope"));
          }
        }
      }
    } catch {
      // Malformed bodies are represented by status and error code only.
    }
  }

  return { path, stage: normalizedStage, grantType, requestedScopeNames };
}

async function responseMetadata(response: Response): Promise<SafeOAuthResponse> {
  let oauthErrorCode: string | null = null;
  let grantedScopeNames: string[] = [];

  try {
    const body: unknown = await response.clone().json();
    if (typeof body === "object" && body !== null && !Array.isArray(body)) {
      const record = body as Record<string, unknown>;
      oauthErrorCode = safeOAuthError(record.error ?? record.code);
      grantedScopeNames = scopeNames(record.scope);
      if (!oauthErrorCode && typeof record.url === "string") {
        oauthErrorCode = safeOAuthError(new URL(record.url, response.url || "https://auth.invalid").searchParams.get("error"));
      }
    }
  } catch {
    const location = response.headers.get("location");
    if (location) {
      try {
        oauthErrorCode = safeOAuthError(new URL(location, response.url || "https://auth.invalid").searchParams.get("error"));
      } catch {
        // Never log malformed redirect values.
      }
    }
  }

  return { oauthErrorCode, grantedScopeNames };
}

function defaultAuthLog(record: Record<string, unknown>): void {
  console.info(record);
}

export async function withOAuthDiagnostics(
  request: Request,
  handler: (request: Request) => Promise<Response>,
  log: AuthLog = defaultAuthLog,
): Promise<Response> {
  const url = new URL(request.url);
  const stage = oauthPaths.get(url.pathname);
  if (!stage) return handler(request);

  const requestInfo = await requestMetadata(request, url.pathname, stage);
  let response: Response;
  try {
    response = await handler(request);
  } catch {
    log({
      event: "oauth_request",
      ...requestInfo,
      status: 500,
      oauthErrorCode: null,
      grantedScopeNames: [],
      authFailureReason: "handler_failure",
    });
    return Response.json({ error: "server_error" }, { status: 500 });
  }

  const responseInfo = await responseMetadata(response);
  log({
    event: "oauth_request",
    ...requestInfo,
    status: response.status,
    ...responseInfo,
    authFailureReason: response.ok || response.status < 400 ? null : responseInfo.oauthErrorCode ?? "oauth_request_rejected",
  });
  return response;
}

export function logMcpAuthentication(
  request: Request,
  response: Response,
  options: { grantedScopeNames?: string[]; authFailureReason?: string },
  log: AuthLog = defaultAuthLog,
): void {
  const authorization = request.headers.get("authorization");
  let authFailureReason = options.authFailureReason ?? null;

  if (!authFailureReason && response.status === 401) {
    authFailureReason = authorization?.startsWith("Bearer ") ? "bearer_token_rejected" : "bearer_token_missing";
  } else if (!authFailureReason && response.status === 403) {
    const challenge = response.headers.get("www-authenticate") ?? "";
    authFailureReason = /error="insufficient_scope"/i.test(challenge) ? "required_scope_missing" : "mcp_authorization_denied";
  }

  log({
    event: "mcp_authentication",
    path: "/mcp",
    status: response.status,
    requestedScopeNames: ["mcp"],
    grantedScopeNames: scopeNames((options.grantedScopeNames ?? []).join(" ")),
    oauthErrorCode: null,
    authFailureReason,
    ...(response.status === 401 && response.headers.get("www-authenticate")
      ? { wwwAuthenticate: response.headers.get("www-authenticate") }
      : {}),
  });
}
