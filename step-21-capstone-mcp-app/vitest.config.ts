import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests never dial the database: the integration suite replaces the tenant
// database layer, and the unit suite touches no database at all.

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Tests run without .dev.vars, because that file holds real secrets. These
      // are test-only values, never credentials for any deployed environment.
      miniflare: {
        bindings: {
          BETTER_AUTH_SECRET: "test-only-better-auth-secret-32-characters",
          REQUEST_STATE_HMAC_SECRET: "test-only-request-state-secret-32-characters",
        },
      },
    }),
  ],
  test: {
    include: ["tests/workers/**/*.vitest.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});

