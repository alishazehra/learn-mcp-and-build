import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Hyperdrive bindings must resolve to a local Postgres connection string
// before Miniflare starts. Tests never dial it: the integration suite replaces
// the tenant database layer, and the unit suite touches no database at all.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_SHARED ??=
  "postgres://test:test@localhost:5432/step17_shared";
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_TENANT_1 ??=
  "postgres://test:test@localhost:5432/step17_tenant_1";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
    }),
  ],
  test: {
    include: ["tests/workers/**/*.vitest.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});

