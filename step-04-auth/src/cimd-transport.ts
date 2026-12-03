const ALLOWED_CLIENT_HOSTS = new Set(["claude.ai", "chatgpt.com"]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export async function fetchClientMetadataResource(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const target = new URL(input instanceof Request ? input.url : input.toString());
  if (
    target.protocol !== "https:" ||
    target.port !== "" ||
    target.username !== "" ||
    target.password !== "" ||
    target.hash !== "" ||
    !ALLOWED_CLIENT_HOSTS.has(target.hostname)
  ) {
    throw new Error("CIMD fetch is limited to HTTPS metadata on Claude and ChatGPT hosts.");
  }

  const response = await fetch(new Request(target, { ...init, redirect: "manual" }));
  if (REDIRECT_STATUSES.has(response.status)) {
    throw new Error(`CIMD metadata redirects are not allowed (HTTP ${response.status}).`);
  }
  return response;
}
