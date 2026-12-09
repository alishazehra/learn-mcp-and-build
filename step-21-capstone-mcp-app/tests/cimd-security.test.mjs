import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchClientMetadataResource } from "../src/auth.ts";

test("CIMD metadata fetch rejects unsafe hosts and never follows redirects", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (request) => {
    requests.push(request);
    return new Response("metadata", { status: 200 });
  };
  try {
    for (const url of [
      "http://claude.ai/client.json",
      "https://evil.example/client.json",
      "https://claude.ai.evil.example/client.json",
      "https://user@chatgpt.com/client.json",
      "https://chatgpt.com:8443/client.json",
    ]) await assert.rejects(fetchClientMetadataResource(url));
    await fetchClientMetadataResource("https://claude.ai/client.json");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].redirect, "manual");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
