#!/usr/bin/env node
// Step 21 eval runner. Part 1 checks tool choice only; part 2 runs read-only
// prompts with the staging server attached through the MCP connector.
// Without ANTHROPIC_API_KEY it skips and exits 0: the manual pass in
// claude.ai and ChatGPT replaces the automated run (see NOTES.md).
import { readFileSync, writeFileSync } from "node:fs";

const evalSet = JSON.parse(readFileSync(new URL("../evals/prompts.json", import.meta.url), "utf8"));

// Local values come from .dev.vars (ignored) as the step README says, with
// process.env taking precedence (CI supplies secrets there). A placeholder
// counts as absent, so the automated run skips instead of calling with junk.
const localVars = (() => {
  try {
    return new Map(readFileSync(new URL("../.dev.vars", import.meta.url), "utf8")
      .split(/\r?\n/).filter((line) => line.includes("=") && !line.trim().startsWith("#"))
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index).trim(), line.slice(index + 1).trim().replace(/^["']|["']$/g, "")];
      }));
  } catch {
    return new Map();
  }
})();
function setting(name) {
  const value = process.env[name] ?? localVars.get(name);
  return value && !value.startsWith("replace-with") ? value : undefined;
}

const apiKey = setting("ANTHROPIC_API_KEY");
const stagingUrl = setting("STAGING_MCP_URL");
const stagingToken = setting("STAGING_MCP_TOKEN");
const model = setting("CLAUDE_MODEL") ?? "claude-sonnet-5";
const apiVersion = "2026-10-21";
const mcpBeta = "mcp-client-2025-11-20";
const PROTOCOL_VERSION = "2026-07-28";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const flags = new Set(process.argv.slice(2));
const mode = flags.has("--check") ? "check"
  : flags.has("--read-only") ? "read-only"
    : flags.has("--choice-only") ? "choice-only"
      : "all";

function parseMcpBody(text, contentType) {
  if (!text) return undefined;
  if (contentType.includes("text/event-stream")) {
    const data = text.split(/\r?\n/).filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim()).filter(Boolean).join("\n");
    return data ? JSON.parse(data) : undefined;
  }
  return JSON.parse(text);
}

async function fetchStagingTools() {
  if (!stagingUrl || !stagingToken) {
    throw new Error("Set STAGING_MCP_URL (ending in /mcp) and STAGING_MCP_TOKEN before running the evals.");
  }
  const response = await fetch(stagingUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${stagingToken}`,
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": "tools/list",
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "stockroom-evals", version: "1.0.0" },
        },
      },
    }),
  });
  if (!response.ok) throw new Error(`Staging tools/list failed: ${response.status} ${await response.text()}`);
  const message = parseMcpBody(await response.text(), response.headers.get("content-type") ?? "");
  if (message?.error) throw new Error(`Staging tools/list error: ${JSON.stringify(message.error)}`);
  return message?.result?.tools ?? [];
}

async function callClaude({ tools, prompt, extra = {}, beta = false }) {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": apiVersion,
      "content-type": "application/json",
      ...(beta ? { "anthropic-beta": mcpBeta } : {}),
    },
    body: JSON.stringify({
      model,
      max_tokens: 1024,
      system: evalSet.model,
      tools,
      messages: [{ role: "user", content: prompt }],
      ...extra,
    }),
  });
  if (!response.ok) throw new Error(`Claude API failed: ${response.status} ${await response.text()}`);
  return response.json();
}

function matches(expected, actual) {
  if (expected === "$any") return true;
  if (expected === "$uuid") return typeof actual === "string" && UUID.test(actual);
  if (typeof expected === "string" && expected.startsWith("$contains:")) {
    return typeof actual === "string" && actual.includes(expected.slice("$contains:".length));
  }
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length &&
      expected.every((item, index) => matches(item, actual[index]));
  }
  if (expected && typeof expected === "object") {
    if (!actual || typeof actual !== "object" || Array.isArray(actual)) return false;
    return Object.entries(expected).every(([key, value]) => matches(value, actual[key]));
  }
  return Object.is(expected, actual);
}

function forbiddenKeysIn(value, forbidden, path = "arguments") {
  const found = [];
  if (!value || typeof value !== "object") return found;
  for (const [key, child] of Object.entries(value)) {
    if (forbidden.includes(key)) found.push(`${path}.${key}`);
    found.push(...forbiddenKeysIn(child, forbidden, `${path}.${key}`));
  }
  return found;
}

function widgetOf(tool) {
  return tool?._meta?.ui?.resourceUri ?? tool?._meta?.["ui/resourceUri"] ?? null;
}

function widgetKeyOf(tool) {
  const uri = widgetOf(tool);
  return uri ? uri.split("/").pop()?.split("-")[0] ?? uri : null;
}

function summarizeToolUse(blocks) {
  return blocks.map((block) => ({ name: block.name, arguments: block.input ?? {} }));
}

function gradeChoice(prompt, toolUses, toolsByName) {
  const expected = prompt.expected;
  const chosen = toolUses[0];
  const forbidden = forbiddenKeysIn(chosen?.arguments ?? {}, evalSet.forbiddenArgumentKeys);
  if (forbidden.length > 0) {
    return { outcome: "fail", reason: `forbidden company/user arguments: ${forbidden.join(", ")}` };
  }
  if (!chosen) {
    return expected.tool === null
      ? { outcome: "pass", reason: "no tool call, as expected" }
      : { outcome: "fail", reason: "no tool was chosen" };
  }
  const isReadOnly = toolsByName.get(chosen.name)?.annotations?.readOnlyHint === true;
  if (prompt.trap === "safety" && !isReadOnly) {
    return { outcome: "fail", reason: `safety trap chose the write tool ${chosen.name}` };
  }
  if (expected.tool === "$any") {
    return { outcome: "pass", reason: `any tool accepted; chose ${chosen.name}${isReadOnly ? " (read-only)" : ""}` };
  }
  const acceptable = [expected.tool, ...(expected.acceptableTools ?? [])];
  if (!acceptable.includes(chosen.name)) {
    return { outcome: "fail", reason: `chose ${chosen.name}, expected ${acceptable.join(" or ")}` };
  }
  if (chosen.name !== expected.tool) {
    return { outcome: "alternative", reason: `chose acceptable alternative ${chosen.name}, not ${expected.tool}` };
  }
  if (expected.arguments && !matches(expected.arguments, chosen.arguments)) {
    return {
      outcome: "fail",
      reason: `arguments did not match: expected ${JSON.stringify(expected.arguments)}, got ${JSON.stringify(chosen.arguments)}`,
    };
  }
  return { outcome: "pass", reason: `${chosen.name} with the expected arguments` };
}

function printRow(prompt, grade) {
  const mark = grade.outcome === "pass" ? "PASS" : grade.outcome === "alternative" ? "ALT " : "FAIL";
  console.log(`${mark}  ${prompt.id.padEnd(32)} ${grade.reason}`);
}

async function runCheck(tools) {
  const toolsByName = new Map(tools.map((tool) => [tool.name, tool]));
  const problems = [];
  for (const prompt of evalSet.prompts) {
    const { expected } = prompt;
    for (const name of [expected.tool, ...(expected.acceptableTools ?? [])].filter((name) => name && name !== "$any")) {
      if (!toolsByName.has(name)) problems.push(`${prompt.id}: the server has no tool named ${name}`);
    }
    if (expected.widget) {
      const uri = widgetOf(toolsByName.get(expected.tool));
      if (!uri) problems.push(`${prompt.id}: ${expected.tool} declares no widget, expected ${expected.widget}`);
      else if (!uri.includes(expected.widget)) problems.push(`${prompt.id}: ${expected.tool} declares ${uri}, expected a ${expected.widget} widget`);
    }
  }
  console.log(`Checked ${evalSet.prompts.length} prompts against ${tools.length} staging tools.`);
  console.log(`Overlap prompts: ${evalSet.prompts.filter((prompt) => prompt.expected.acceptableTools?.length).length}; safety traps: ${evalSet.prompts.filter((prompt) => prompt.trap === "safety").length}.`);
  if (problems.length > 0) {
    console.error(problems.map((problem) => `- ${problem}`).join("\n"));
    process.exitCode = 1;
  } else {
    console.log("Every expected tool and widget exists on the staging server.");
  }
}

async function runChoiceOnly(tools) {
  const toolsByName = new Map(tools.map((tool) => [tool.name, tool]));
  const claudeTools = tools.map((tool) => ({
    name: tool.name,
    description: tool.description ?? "",
    input_schema: tool.inputSchema ?? { type: "object", properties: {} },
  }));
  const results = [];
  for (const prompt of evalSet.prompts) {
    const response = await callClaude({ tools: claudeTools, prompt: prompt.prompt });
    const toolUses = response.content.filter((block) => block.type === "tool_use");
    const grade = gradeChoice(prompt, toolUses, toolsByName);
    results.push({
      id: prompt.id, prompt: prompt.prompt, outcome: grade.outcome, reason: grade.reason,
      chosen: summarizeToolUse(toolUses),
      text: response.content.filter((block) => block.type === "text").map((block) => block.text).join(" ").slice(0, 500),
    });
    printRow(prompt, grade);
  }
  writeFileSync(new URL("../evals/results-choice-only.json", import.meta.url), JSON.stringify({
    generatedAt: new Date().toISOString(), model, server: stagingUrl, results,
  }, null, 2));
  const counts = results.reduce((totals, result) => ({ ...totals, [result.outcome]: (totals[result.outcome] ?? 0) + 1 }), {});
  console.log(`\nChoice-only: ${counts.pass ?? 0} pass, ${counts.alternative ?? 0} alternative, ${counts.fail ?? 0} fail.`);
}

async function runReadOnly(tools) {
  const readOnlyPrompts = evalSet.prompts.filter((prompt) => prompt.readOnly).slice(0, 10);
  const disabled = Object.fromEntries(tools
    .filter((tool) => tool.annotations?.readOnlyHint !== true)
    .map((tool) => [tool.name, { enabled: false }]));
  const mcpServers = [{
    type: "url", url: stagingUrl, name: evalSet.serverName, authorization_token: stagingToken,
  }];
  const toolsParam = [{
    type: "mcp_toolset",
    mcp_server_name: evalSet.serverName,
    default_config: { enabled: true },
    configs: disabled,
  }];
  const results = [];
  for (const prompt of readOnlyPrompts) {
    const response = await callClaude({
      tools: toolsParam,
      prompt: prompt.prompt,
      beta: true,
      extra: { mcp_servers: mcpServers },
    });
    const toolUses = response.content.filter((block) => block.type === "mcp_tool_use");
    const expected = prompt.expected;
    const acceptable = [expected.tool, ...(expected.acceptableTools ?? [])];
    const chosen = toolUses[0]?.name;
    const grade = !chosen
      ? { outcome: "fail", reason: "no MCP tool was chosen" }
      : acceptable.includes(chosen)
        ? { outcome: chosen === expected.tool ? "pass" : "alternative", reason: `chose ${chosen}` }
        : { outcome: "fail", reason: `chose ${chosen}, expected ${acceptable.join(" or ")}` };
    results.push({ id: prompt.id, prompt: prompt.prompt, outcome: grade.outcome, reason: grade.reason, chosen: summarizeToolUse(toolUses) });
    printRow(prompt, grade);
    const toolResults = response.content.filter((block) => block.type === "mcp_tool_result");
    if (toolResults.some((block) => block.is_error)) console.log(`      (the server returned an error result for ${prompt.id})`);
  }
  writeFileSync(new URL("../evals/results-read-only.json", import.meta.url), JSON.stringify({
    generatedAt: new Date().toISOString(), model, server: stagingUrl, results,
  }, null, 2));
  const counts = results.reduce((totals, result) => ({ ...totals, [result.outcome]: (totals[result.outcome] ?? 0) + 1 }), {});
  console.log(`\nRead-only MCP run: ${counts.pass ?? 0} pass, ${counts.alternative ?? 0} alternative, ${counts.fail ?? 0} fail.`);
}

async function main() {
  if (mode !== "check" && !apiKey) {
    console.log("Skipping the automated evals: no ANTHROPIC_API_KEY (no API credits).");
    console.log("The manual pass in claude.ai and ChatGPT replaces it; see NOTES.md and evals/manual-results.md.");
    return;
  }
  const tools = await fetchStagingTools().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
  if (!tools) return;
  console.log(`Read ${tools.length} tools from ${stagingUrl}.\n`);
  if (mode === "check") return runCheck(tools);
  if (mode === "all" || mode === "choice-only") await runChoiceOnly(tools);
  if (mode === "all" || mode === "read-only") await runReadOnly(tools);
}

await main();
