let buffer = "";
let depth = 0;
let inString = false;
let escaped = false;
let start = -1;

function emit(raw) {
  try {
    const event = JSON.parse(raw);
    const request = event.event?.request ?? {};
    const response = event.event?.response ?? {};
    let path = "unknown";
    try { path = new URL(request.url).pathname; } catch {}
    const records = (event.logs ?? []).map((entry) => {
      let value = entry.message ?? entry;
      if (Array.isArray(value) && value.length === 1) value = value[0];
      if (typeof value === "string") { try { value = JSON.parse(value); } catch { return null; } }
      if (typeof value !== "object" || value === null) return null;
      if (value.event !== "oauth_request" && value.event !== "mcp_authentication") return null;
      return {
        event: value.event,
        path: value.path,
        stage: value.stage,
        status: value.status,
        grantType: value.grantType,
        requestedScopeNames: value.requestedScopeNames,
        grantedScopeNames: value.grantedScopeNames,
        oauthErrorCode: value.oauthErrorCode,
        authFailureReason: value.authFailureReason,
      };
    }).filter(Boolean);
    process.stdout.write(`${JSON.stringify({
      version: event.scriptVersion?.id ?? null,
      method: request.method ?? null,
      path,
      status: response.status ?? null,
      outcome: event.outcome ?? null,
      exceptionNames: (event.exceptions ?? []).map((item) => typeof item === "string" ? "exception" : item?.name ?? "exception"),
      safeAuthRecords: records,
    })}\n`);
  } catch {}
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  for (const char of chunk) {
    if (start < 0) {
      if (char === "{") { start = buffer.length; depth = 1; inString = false; escaped = false; }
      buffer += char;
      continue;
    }
    buffer += char;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{") depth++;
    else if (char === "}") {
      depth--;
      if (depth === 0) { emit(buffer.slice(start)); buffer = ""; start = -1; }
    }
  }
});
