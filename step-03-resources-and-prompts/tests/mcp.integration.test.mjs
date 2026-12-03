import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const endpoint = process.env.MCP_URL ?? "http://127.0.0.1:8787/mcp";
const protocolVersion = "2026-07-28";
const metadata = {
  "io.modelcontextprotocol/protocolVersion": protocolVersion,
  "io.modelcontextprotocol/clientCapabilities": {},
};
let requestId = 1;

async function request(method, params = {}, toolName) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": protocolVersion,
    "Mcp-Method": method,
  };
  if (toolName) headers["Mcp-Name"] = toolName;

  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: requestId++,
      method,
      params: { ...params, _meta: metadata },
    }),
  });
  assert.equal(response.status, 200, `${method} returned HTTP ${response.status}`);
  return response;
}

async function result(method, params = {}, toolName) {
  const response = await request(method, params, toolName);
  const message = await response.json();
  assert.equal(message.error, undefined, JSON.stringify(message.error));
  return message.result;
}

async function tool(name, args) {
  return result("tools/call", { name, arguments: args }, name);
}

async function openResourceChangeStream() {
  const response = await request("subscriptions/listen", {
    notifications: { resourcesListChanged: true },
  });
  assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";

  async function nextEvent() {
    while (true) {
      const separator = buffered.indexOf("\n\n");
      if (separator >= 0) {
        const event = buffered.slice(0, separator);
        buffered = buffered.slice(separator + 2);
        return event;
      }
      const { done, value } = await reader.read();
      assert.equal(done, false, "subscription stream closed unexpectedly");
      buffered += decoder.decode(value, { stream: true });
    }
  }

  const acknowledgement = await nextEvent();
  assert.match(acknowledgement, /notifications\/subscriptions\/acknowledged/);
  return {
    nextEvent,
    close: () => reader.cancel(),
  };
}

test("Step 03 MCP tools, resources, prompt, notifications, and KV isolation", async () => {
  const worker = await result("tools/list");
  assert.deepEqual(
    worker.tools.map(({ name }) => name).sort(),
    ["create_note", "delete_note", "get_note", "list_notes"],
  );

  const templateSource = await readFile(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(templateSource, /new ResourceTemplate\("note:\/\/{id}"/);
  assert.doesNotMatch(templateSource, /notes:\/\//);

  const prompts = await result("prompts/list");
  assert.deepEqual(prompts.prompts.map(({ name }) => name), ["summarize_notes"]);
  const promptWithoutTag = await result(
    "prompts/get",
    { name: "summarize_notes" },
    "summarize_notes",
  );
  const promptWithTag = await result(
    "prompts/get",
    { name: "summarize_notes", arguments: { tag: "quarterly planning" } },
    "summarize_notes",
  );
  assert.match(promptWithoutTag.messages[0].content.text, /list_notes/);
  assert.match(promptWithoutTag.messages[0].content.text, /note:\/\/{id}/);
  assert.match(promptWithTag.messages[0].content.text, /quarterly planning/);

  const createStream = await openResourceChangeStream();
  let created;
  try {
    const createdResult = await tool("create_note", {
      title: `Step 03 integration ${Date.now()}`,
      content: "Resource content for the MCP integration check.",
    });
    created = createdResult.structuredContent;
    assert.equal(created.content, "Resource content for the MCP integration check.");
    const createdEvent = await createStream.nextEvent();
    assert.match(createdEvent, /notifications\/resources\/list_changed/);
  } finally {
    await createStream.close();
  }

  const listedTools = await tool("list_notes", { limit: 50 });
  assert.ok(listedTools.structuredContent.notes.some(({ id }) => id === created.id));
  const listedResources = await result("resources/list");
  const resource = listedResources.resources.find(({ uri }) => uri === `note://${created.id}`);
  assert.ok(resource, "resources/list should enumerate the created note using note://");
  const read = await result("resources/read", { uri: resource.uri }, resource.uri);
  assert.match(read.contents[0].text, /Resource content for the MCP integration check\./);
  assert.equal(read.contents[0].uri, `note://${created.id}`);

  const fetchedTool = await tool("get_note", { id: created.id });
  assert.equal(fetchedTool.structuredContent.content, created.content);
  const missingResource = await request("resources/read", {
    uri: "note://00000000-0000-0000-0000-000000000001",
  }, "note://00000000-0000-0000-0000-000000000001");
  const missingMessage = await missingResource.json();
  assert.ok(missingMessage.error, "missing resource IDs should return an MCP error");
  assert.match(missingMessage.error.message, /not found/i);
  const invalidResource = await request(
    "resources/read",
    { uri: "note://not-a-uuid" },
    "note://not-a-uuid",
  );
  const invalidMessage = await invalidResource.json();
  assert.ok(invalidMessage.error, "invalid resource IDs should return an MCP error");
  assert.match(invalidMessage.error.message, /not found/i);

  const deleteStream = await openResourceChangeStream();
  try {
    const deleted = await tool("delete_note", { id: created.id });
    assert.equal(deleted.structuredContent.deleted, true);
    const deletedEvent = await deleteStream.nextEvent();
    assert.match(deletedEvent, /notifications\/resources\/list_changed/);
  } finally {
    await deleteStream.close();
  }

  const step03ConfigText = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const step02ConfigText = await readFile(
    new URL("../../step-02-tool-design/wrangler.jsonc", import.meta.url),
    "utf8",
  );
  const step03Config = JSON.parse(step03ConfigText.replace(/^\uFEFF/, ""));
  const step02Config = JSON.parse(step02ConfigText.replace(/^\uFEFF/, ""));
  assert.equal(step03Config.kv_namespaces[0].binding, "NOTES");
  assert.notEqual(step03Config.kv_namespaces[0].id, step02Config.kv_namespaces[0].id);
});
