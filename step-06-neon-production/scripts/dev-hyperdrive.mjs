import { existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const varsPath = fileURLToPath(new URL("../.dev.vars", import.meta.url));
if (!existsSync(varsPath)) {
  throw new Error("Create the ignored .dev.vars file with the local Hyperdrive connection setting first.");
}

const vars = readFileSync(varsPath, "utf8");
const connection = vars
  .split(/\r?\n/)
  .find((line) => line.startsWith("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE="))
  ?.slice("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=".length)
  .trim()
  .replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted);

if (!connection) {
  throw new Error("Add the local dev branch connection for HYPERDRIVE to the ignored .dev.vars file.");
}

const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const child = spawn(process.execPath, [wrangler, "dev", "--env", "development"], {
  stdio: "inherit",
  env: {
    ...process.env,
    CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: connection,
  },
});

child.on("error", (error) => {
  console.error(`Could not start Wrangler: ${error.message}`);
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
