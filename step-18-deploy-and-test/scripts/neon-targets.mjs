import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Step 18 uses two Neon branches: `step-18` for production and `step-18-staging`
// for staging, which local development also uses. Each branch holds a shared
// database and one enterprise (dedicated) tenant database, has its own endpoint
// host, and has its own connector password. Scripts resolve them from the
// environment (CI) or ignored .dev.vars so no environment is ever guessed.
const varsPath = fileURLToPath(new URL("../.dev.vars", import.meta.url));
const vars = existsSync(varsPath) ? readFileSync(varsPath, "utf8") : "";

export function setting(name) {
  if (process.env[name] !== undefined) return process.env[name];
  return vars.split(/\r?\n/)
    .find((line) => line.startsWith(`${name}=`))
    ?.slice(name.length + 1).trim()
    .replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted);
}

export function environment() {
  const index = process.argv.indexOf("--env");
  const value = index === -1 ? "staging" : process.argv[index + 1];
  if (!["production", "staging", "all"].includes(value)) {
    throw new Error(`--env must be production, staging or all, not "${value}".`);
  }
  return value;
}

const hostSettings = {
  production: "STEP_18_PROD_NEON_HOST",
  staging: "STEP_18_STAGING_NEON_HOST",
};

export function expectedHost(selectedEnvironment) {
  const name = hostSettings[selectedEnvironment];
  if (!name) throw new Error(`No Neon host is defined for "${selectedEnvironment}".`);
  const host = setting(name);
  if (!host || host.startsWith("replace-with-")) {
    throw new Error(`Set ${name} in the environment or ignored .dev.vars to the ${selectedEnvironment} Step 18 Neon endpoint host.`);
  }
  return host;
}

export const databaseTargets = [
  {
    environment: "production", tier: "shared", database: "step18_shared",
    owner: "STEP_18_PRODUCTION_SHARED_OWNER_URL", connector: "STEP_18_PRODUCTION_SHARED_CONNECTOR_URL",
    org: "STEP_18_PRODUCTION_SHARED_ORG_ID", label: "production shared",
  },
  {
    environment: "production", tier: "tenant-1", database: "step18_tenant_1",
    owner: "STEP_18_PRODUCTION_TENANT_OWNER_URL", connector: "STEP_18_PRODUCTION_TENANT_CONNECTOR_URL",
    org: "STEP_18_PRODUCTION_TENANT_ORG_ID", label: "production tenant-1",
  },
  {
    environment: "staging", tier: "shared", database: "step18_staging_shared",
    owner: "STEP_18_STAGING_SHARED_OWNER_URL", connector: "STEP_18_STAGING_SHARED_CONNECTOR_URL",
    org: "STEP_18_STAGING_SHARED_ORG_ID", label: "staging shared",
  },
  {
    environment: "staging", tier: "tenant-1", database: "step18_staging_tenant_1",
    owner: "STEP_18_STAGING_TENANT_OWNER_URL", connector: "STEP_18_STAGING_TENANT_CONNECTOR_URL",
    org: "STEP_18_STAGING_TENANT_ORG_ID", label: "staging tenant-1",
  },
];

export function targetsFor(selectedEnvironment) {
  if (selectedEnvironment === "all") return databaseTargets;
  return databaseTargets.filter((target) => target.environment === selectedEnvironment);
}

function otherEnvironmentConnector(target) {
  return databaseTargets.find((candidate) =>
    candidate.environment !== target.environment && candidate.tier === target.tier)?.connector;
}

function otherEnvironmentHost(target) {
  const otherEnvironment = target.environment === "production" ? "staging" : "production";
  const value = setting(hostSettings[otherEnvironment]);
  return value && !value.startsWith("replace-with-") ? value : undefined;
}

export function requiredUrl(target, kind) {
  const name = kind === "owner" ? target.owner : target.connector;
  const value = setting(name);
  if (!value) throw new Error(`Set ${name} in the environment or ignored .dev.vars for ${target.label}.`);
  let url;
  try { url = new URL(value); } catch { throw new Error(`${name} is not a valid PostgreSQL URL.`); }
  const database = decodeURIComponent(url.pathname.slice(1));
  const host = expectedHost(target.environment);
  if (url.hostname !== host || database !== target.database ||
      !["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error(`Safety stop: ${name} must target ${target.database} on the configured ${target.environment} Step 18 Neon host.`);
  }
  const conflictingHost = otherEnvironmentHost(target);
  if (conflictingHost && conflictingHost === host) {
    throw new Error("Safety stop: production and staging must use different Neon endpoint hosts.");
  }
  if (kind === "connector") {
    const otherName = otherEnvironmentConnector(target);
    const otherValue = otherName ? setting(otherName) : undefined;
    if (otherValue) {
      let otherUrl;
      try { otherUrl = new URL(otherValue); } catch { otherUrl = undefined; }
      if (otherUrl?.password && url.password === otherUrl.password) {
        throw new Error(`Safety stop: ${name} and ${otherName} must use different connector passwords.`);
      }
    }
  }
  return value;
}
