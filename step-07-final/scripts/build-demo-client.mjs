import { build } from "esbuild";

await build({
  entryPoints: ["src/demo-client.ts"],
  outfile: "src/demo-client.js.txt",
  bundle: true,
  minify: true,
  format: "iife",
  platform: "browser",
  target: ["es2022"],
});
