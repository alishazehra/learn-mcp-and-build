import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { createAuthClient } from "better-auth/client";

const authClient = createAuthClient({
  baseURL: window.location.origin,
  basePath: "/",
  plugins: [oauthProviderClient()],
});
const clientStorageKey = "stockroom-demo.oauth-client-id";
const tokenStorageKey = "stockroom-demo.access-token";
const stateStorageKey = "stockroom-demo.oauth-state";
const verifierStorageKey = "stockroom-demo.pkce-verifier";
const origin = window.location.origin;
const resource = `${origin}/mcp`;
const redirectUri = `${origin}/demo/callback`;
const scopes = "mcp";

const form = document.querySelector<HTMLFormElement>("#auth-form");
const modeInput = document.querySelector<HTMLInputElement>("#auth-mode");
const nameInput = document.querySelector<HTMLInputElement>("#name");
const emailInput = document.querySelector<HTMLInputElement>("#email");
const passwordInput = document.querySelector<HTMLInputElement>("#password");
const nameField = document.querySelector<HTMLElement>("#name-field");
const title = document.querySelector<HTMLElement>("#auth-title");
const submit = document.querySelector<HTMLButtonElement>("#auth-submit");
const toggle = document.querySelector<HTMLButtonElement>("#auth-toggle");
const authStatus = document.querySelector<HTMLElement>("#auth-status");
const consentCard = document.querySelector<HTMLElement>("#consent-card");
const consentDetails = document.querySelector<HTMLElement>("#consent-details");
const consentAccept = document.querySelector<HTMLButtonElement>("#consent-accept");
const toolsCard = document.querySelector<HTMLElement>("#tools-card");
const toolSelect = document.querySelector<HTMLSelectElement>("#tool");
const callButton = document.querySelector<HTMLButtonElement>("#call");
const seedButton = document.querySelector<HTMLButtonElement>("#seed-demo");
const args = document.querySelector<HTMLTextAreaElement>("#args");
const toolStatus = document.querySelector<HTMLElement>("#tool-status");
const result = document.querySelector<HTMLElement>("#result");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function errorMessage(value: unknown, fallback: string): string {
  if (!isRecord(value)) return fallback;
  if (typeof value.error_description === "string") return value.error_description;
  if (isRecord(value.error) && typeof value.error.message === "string") return value.error.message;
  if (typeof value.error === "string") return value.error;
  return fallback;
}

function oauthContinuationPresent(): boolean {
  const params = new URLSearchParams(location.search);
  return params.has("sig") || params.has("ba_param");
}

function setMode(mode: "signin" | "signup"): void {
  if (!modeInput || !nameField || !title || !submit || !toggle) return;
  modeInput.value = mode;
  const signingUp = mode === "signup";
  nameField.hidden = !signingUp;
  title.textContent = signingUp ? "Create your Stockroom account" : "Sign in to Stockroom";
  submit.textContent = signingUp ? "Create account" : "Sign in";
  toggle.textContent = signingUp ? "Already have an account? Sign in" : "New here? Create an account";
}

function randomBase64Url(byteCount: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteCount));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function getDemoClientId(): Promise<string> {
  const saved = sessionStorage.getItem(clientStorageKey);
  if (saved) return saved;

  const response = await fetch("/oauth2/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Stockroom Browser Demo",
      client_uri: origin,
      redirect_uris: [redirectUri],
      response_types: ["code"],
      grant_types: ["authorization_code"],
      token_endpoint_auth_method: "none",
      application_type: "web",
      scope: scopes,
    }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || !isRecord(body) || typeof body.client_id !== "string") {
    throw new Error(errorMessage(body, `OAuth client registration failed (HTTP ${response.status}).`));
  }
  sessionStorage.setItem(clientStorageKey, body.client_id);
  return body.client_id;
}

async function beginAuthorization(): Promise<void> {
  if (toolStatus) toolStatus.textContent = "Preparing secure authorization…";
  const clientId = await getDemoClientId();
  const verifier = randomBase64Url(48);
  const challengeBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(challengeBytes)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const state = randomBase64Url(32);
  sessionStorage.setItem(verifierStorageKey, verifier);
  sessionStorage.setItem(stateStorageKey, state);

  const authorizeUrl = new URL("/oauth2/authorize", origin);
  authorizeUrl.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: scopes,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource,
  }).toString();
  const response = await fetch(authorizeUrl, {
    headers: { Accept: "application/json" },
    credentials: "same-origin",
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || !isRecord(body) || body.redirect !== true || typeof body.url !== "string") {
    throw new Error(errorMessage(body, `OAuth authorization failed (HTTP ${response.status}).`));
  }
  window.location.assign(new URL(body.url, origin));
}

async function requestMcp(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  const accessToken = sessionStorage.getItem(tokenStorageKey);
  if (!accessToken) throw new Error("Authorize the demo first.");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "Mcp-Method": method,
    "MCP-Protocol-Version": "2026-07-28",
  };
  if (method === "tools/call") {
    if (typeof params.name !== "string" || !params.name.trim()) {
      throw new Error("Select a tool before calling it.");
    }
    headers["Mcp-Name"] = params.name;
  }
  const response = await fetch("/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(errorMessage(body, `Request failed (HTTP ${response.status}).`));
  return body;
}

async function loadTools(): Promise<void> {
  if (!toolStatus || !toolSelect || !result) return;
  toolStatus.textContent = "Loading tools…";
  try {
    const response = await requestMcp("tools/list");
    const tools = isRecord(response) && isRecord(response.result) ? response.result.tools : undefined;
    if (!Array.isArray(tools) || !tools.every((item) => isRecord(item) && typeof item.name === "string")) {
      throw new Error("The server returned an invalid tool list.");
    }
    toolSelect.replaceChildren(...tools.map((item) => {
      const option = document.createElement("option");
      option.value = String(item.name);
      option.textContent = `${String(item.name)} — ${typeof item.description === "string" ? item.description : ""}`;
      return option;
    }));
    toolSelect.selectedIndex = tools.length > 0 ? 0 : -1;
    if (callButton) callButton.disabled = tools.length === 0;
    toolStatus.textContent = `Loaded ${tools.length} tools.`;
    result.textContent = JSON.stringify(tools, null, 2);
  } catch (error) {
    if (callButton) callButton.disabled = true;
    toolStatus.textContent = error instanceof Error ? error.message : "Could not load tools.";
  }
}

async function finishAuthorization(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const code = params.get("code");
  const returnedState = params.get("state");
  const expectedState = sessionStorage.getItem(stateStorageKey);
  const verifier = sessionStorage.getItem(verifierStorageKey);
  history.replaceState(null, "", "/demo/callback");
  if (params.has("error")) throw new Error(params.get("error_description") || params.get("error") || "Authorization was denied.");
  if (!code || !returnedState || returnedState !== expectedState || !verifier) {
    throw new Error("The OAuth callback was incomplete or did not match this browser session. Authorize again.");
  }

  const formBody = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: sessionStorage.getItem(clientStorageKey) ?? "",
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    resource,
  });
  const response = await fetch("/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: formBody,
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || !isRecord(body) || typeof body.access_token !== "string") {
    throw new Error(errorMessage(body, `OAuth token exchange failed (HTTP ${response.status}).`));
  }
  sessionStorage.setItem(tokenStorageKey, body.access_token);
  sessionStorage.removeItem(verifierStorageKey);
  sessionStorage.removeItem(stateStorageKey);
  if (toolStatus) toolStatus.textContent = "Authorized. Loading tools…";
  await loadTools();
}

toggle?.addEventListener("click", () => setMode(modeInput?.value === "signup" ? "signin" : "signup"));

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!emailInput || !passwordInput || !authStatus || !submit || !modeInput) return;
  authStatus.textContent = "Working…";
  submit.disabled = true;
  try {
    const credentials = { email: emailInput.value.trim(), password: passwordInput.value };
    const result = modeInput.value === "signup"
      ? await authClient.signUp.email({ ...credentials, name: nameInput?.value.trim() ?? "" })
      : await authClient.signIn.email(credentials);
    if (result.error) throw new Error(result.error.message || "Authentication failed.");

    if (modeInput.value === "signup" && oauthContinuationPresent()) {
      const continuation = await authClient.oauth2.continue({ created: true });
      if (continuation.error) throw new Error(continuation.error.message || "Could not continue OAuth sign-up.");
    } else if (!oauthContinuationPresent()) {
      await beginAuthorization();
    }
  } catch (error) {
    authStatus.textContent = error instanceof Error ? error.message : "Authentication failed. Please try again.";
  } finally {
    submit.disabled = false;
  }
});

document.querySelector<HTMLButtonElement>("#authorize")?.addEventListener("click", () => {
  void beginAuthorization().catch((error: unknown) => {
    if (toolStatus) toolStatus.textContent = error instanceof Error ? error.message : "Could not start authorization.";
  });
});

document.querySelector<HTMLButtonElement>("#load")?.addEventListener("click", () => void loadTools());
seedButton?.addEventListener("click", async () => {
  if (!toolStatus || !toolSelect || !args || !result) return;
  seedButton.disabled = true;
  toolStatus.textContent = "Checking this company's sales data…";
  try {
    const response = await fetch("/demo/seed", { method: "POST", credentials: "same-origin" });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok || !isRecord(body)) {
      throw new Error(errorMessage(body, `Demo data request failed (HTTP ${response.status}).`));
    }
    await loadTools();
    const sampleOrderId = typeof body.sampleOrderId === "string" ? body.sampleOrderId : null;
    if (sampleOrderId) {
      toolSelect.value = "get_order";
      args.value = JSON.stringify({ id: sampleOrderId }, null, 2);
      if (callButton) callButton.disabled = false;
      toolStatus.textContent = `${body.seeded === true ? "Demo data added." : "Existing company data kept."} Select get_order and use the sample order ID below.`;
    } else {
      toolStatus.textContent = body.seeded === true
        ? "Demo data was added, but no sample order was found. Reload tools and try again."
        : "This company already has sales data; demo rows were not added.";
    }
    result.textContent = JSON.stringify({
      seeded: body.seeded,
      customers: body.customers,
      products: body.products,
      orders: body.orders,
      sampleOrderId,
    }, null, 2);
  } catch (error) {
    toolStatus.textContent = error instanceof Error ? error.message : "Demo data could not be prepared.";
  } finally {
    seedButton.disabled = false;
  }
});
toolSelect?.addEventListener("change", () => {
  if (callButton) callButton.disabled = !toolSelect.value;
});

callButton?.addEventListener("click", async () => {
  if (!toolStatus || !toolSelect || !args || !result) return;
  toolStatus.textContent = "Calling tool…";
  try {
    const parsedArgs: unknown = JSON.parse(args.value);
    if (!isRecord(parsedArgs)) throw new Error("Tool arguments must be a JSON object.");
    const response = await requestMcp("tools/call", { name: toolSelect.value, arguments: parsedArgs });
    const toolResult = isRecord(response) && isRecord(response.result) ? response.result : undefined;
    toolStatus.textContent = toolResult?.isError === true ? "The tool returned an error." : "Tool call complete.";
    result.textContent = JSON.stringify(toolResult, null, 2);
  } catch (error) {
    toolStatus.textContent = error instanceof Error ? error.message : "Request failed.";
  }
});

if (location.pathname === "/sign-up") setMode("signup");
else setMode("signin");

if (location.pathname === "/consent" && consentCard && consentDetails) {
  const params = new URLSearchParams(location.search);
  const clientId = params.get("client_id") ?? "The demo client";
  const redirectTarget = params.get("redirect_uri") ?? "this demo";
  const requestedScopes = (params.get("scope") ?? scopes).split(/\s+/).filter(Boolean);
  consentDetails.textContent = `${clientId} requests ${requestedScopes.join(", ")} access to ${resource} and will return to ${redirectTarget}.`;
  consentCard.hidden = false;
  if (form) form.hidden = true;
  if (toggle) toggle.hidden = true;
  if (toolsCard) toolsCard.hidden = true;
  if (title) title.textContent = "Authorize Stockroom MCP";
  consentAccept?.addEventListener("click", async () => {
    if (!consentAccept || !authStatus) return;
    consentAccept.disabled = true;
    consentAccept.textContent = "Authorizing…";
    authStatus.textContent = "Saving approval…";
    const response = await authClient.oauth2.consent({ accept: true });
    if (response.error) {
      authStatus.textContent = response.error.message || "Could not save authorization.";
      consentAccept.disabled = false;
      consentAccept.textContent = "Authorize / Allow";
    }
  });
}

if (location.pathname === "/demo/callback") {
  void finishAuthorization().catch((error: unknown) => {
    if (toolStatus) toolStatus.textContent = error instanceof Error ? error.message : "Authorization failed.";
  });
} else if (location.pathname === "/demo" && sessionStorage.getItem(tokenStorageKey)) {
  void loadTools();
} else if (location.pathname === "/demo") {
  void authClient.getSession().then(({ data }) => {
    if (data) return beginAuthorization();
  }).catch(() => undefined);
}
