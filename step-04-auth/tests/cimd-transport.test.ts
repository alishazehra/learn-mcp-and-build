import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "../src/cimd-transport";

afterEach(() => vi.unstubAllGlobals());

describe("CIMD metadata fetch redirects", () => {
  for (const status of [301, 302, 303, 307, 308]) {
    it(`rejects HTTP ${status}`, async () => {
      const fetchMock = vi.fn(async () => new Response(null, { status }));
      vi.stubGlobal("fetch", fetchMock);
      await expect(fetchClientMetadataResource("https://claude.ai/oauth/client.json")).rejects.toThrow(`HTTP ${status}`);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect((fetchMock.mock.calls[0]?.[0] as Request).redirect).toBe("manual");
    });
  }

  it("allows 304 Not Modified", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 304 })));
    const response = await fetchClientMetadataResource("https://chatgpt.com/oauth/client.json");
    expect(response.status).toBe(304);
  });

  it("rejects untrusted origins before making a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchClientMetadataResource("https://example.com/client.json")).rejects.toThrow("limited to HTTPS");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
