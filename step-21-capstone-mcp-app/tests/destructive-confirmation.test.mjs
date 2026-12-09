import assert from "node:assert/strict";
import { test } from "node:test";
import { CLIENT_CAPABILITIES_META_KEY, createRequestStateCodec, McpServer } from "@modelcontextprotocol/server";
import {
  confirmationPayloadMatches,
  createConfirmationCodec,
  digestConfirmationArguments,
  requireDestructiveConfirmation,
} from "../src/destructive-confirmation.ts";

const signingKey = "test-only-request-state-secret-with-at-least-32-bytes";
const context = { mcpReq: { method: "tools/call" } };
const tenant = { orgId: "org-a", userId: "user-a" };

async function makePayload(args) {
  return {
    version: 1,
    toolName: "create_order",
    argumentsDigest: await digestConfirmationArguments(args),
    confirmationPhrase: "CREATE",
  };
}

test("confirmation payload rejects changed arguments and tool names", async () => {
  const args = { customerId: "customer-a", items: [{ productId: "product-a", quantity: 1 }] };
  const payload = await makePayload(args);
  assert.equal(confirmationPayloadMatches(payload, {
    toolName: "create_order", argumentsDigest: await digestConfirmationArguments(args), confirmationPhrase: "CREATE",
  }), true);
  assert.equal(confirmationPayloadMatches(payload, {
    toolName: "create_order", argumentsDigest: await digestConfirmationArguments({ ...args, customerId: "customer-b" }), confirmationPhrase: "CREATE",
  }), false);
  assert.equal(confirmationPayloadMatches(payload, {
    toolName: "approve_report", argumentsDigest: payload.argumentsDigest, confirmationPhrase: "CREATE",
  }), false);
});

test("sealed confirmation state rejects replay from another company or user", async () => {
  const codec = createConfirmationCodec(signingKey, tenant);
  const token = await codec.mint(await makePayload({ order: "fixed" }), context);
  await assert.rejects(() => createConfirmationCodec(signingKey, { orgId: "org-b", userId: "user-a" }).verify(token, context));
  await assert.rejects(() => createConfirmationCodec(signingKey, { orgId: "org-a", userId: "user-b" }).verify(token, context));
});

test("the MCP request-state codec rejects expired confirmation state", async () => {
  const codec = createRequestStateCodec({ key: signingKey, ttlSeconds: 1, bind: () => "same-user-and-request" });
  const token = await codec.mint({ confirmedAction: "clear draft" }, context);
  await new Promise((resolve) => setTimeout(resolve, 2_100));
  await assert.rejects(() => codec.verify(token, context));
});

test("destructive actions return form-mode input_required and accept only the bound response", async () => {
  const codec = createConfirmationCodec(signingKey, tenant);
  const server = new McpServer({ name: "test", version: "1" });
  const args = { id: "order-1" };
  const initialContext = {
    mcpReq: {
      method: "tools/call",
      envelope: { [CLIENT_CAPABILITIES_META_KEY]: { elicitation: { form: {} } } },
      requestState: () => undefined,
    },
  };
  const asked = await requireDestructiveConfirmation({
    server, context: initialContext, codec, tenant, toolName: "cancel_order", arguments: args,
    phrase: "CANCEL", summary: "Cancel order order-1",
  });
  assert.equal(asked.confirmed, false);
  assert.equal(asked.response.resultType, "input_required");
  assert.equal(asked.response.inputRequests.confirm_destructive_action.method, "elicitation/create");
  assert.equal(asked.response.inputRequests.confirm_destructive_action.params.mode, "form");

  const retryContext = {
    mcpReq: {
      ...initialContext.mcpReq,
      requestState: () => undefined,
      inputResponses: { confirm_destructive_action: { action: "accept", content: { confirmation: "CANCEL" } } },
    },
  };
  const verifiedState = await codec.verify(asked.response.requestState, retryContext);
  retryContext.mcpReq.requestState = () => verifiedState;
  const accepted = await requireDestructiveConfirmation({
    server, context: retryContext, codec, tenant, toolName: "cancel_order", arguments: args,
    phrase: "CANCEL", summary: "Cancel order order-1",
  });
  assert.equal(accepted.confirmed, true);
});

test("a no-elicitation client gets input_required with sealed requestState and confirms on the second call", async () => {
  const codec = createConfirmationCodec(signingKey, tenant);
  const server = new McpServer({ name: "test", version: "1" });
  const args = { customerId: "customer-a", items: [{ productId: "product-a", quantity: 1 }] };
  const firstContext = { mcpReq: { method: "tools/call", requestState: () => undefined } };
  const options = {
    server, codec, tenant, toolName: "create_order", arguments: args,
    phrase: "CREATE", summary: "Create a new pending sales order",
  };

  const first = await requireDestructiveConfirmation({ ...options, context: firstContext });
  assert.equal(first.confirmed, false);
  assert.equal(first.response.resultType, "input_required");
  assert.equal(typeof first.response.requestState, "string");
  assert.ok(first.response.requestState.length > 0);
  assert.equal(first.response.structuredContent, undefined, "the token must not live only in structuredContent");

  // The client echoes requestState back; the server's verify hook decodes it.
  const verified = await codec.verify(first.response.requestState, firstContext);
  const retryContext = { mcpReq: { ...firstContext.mcpReq, requestState: () => verified } };

  const wrongPhrase = await requireDestructiveConfirmation({ ...options, context: retryContext, confirmation: "cancel" });
  assert.equal(wrongPhrase.confirmed, false);

  const second = await requireDestructiveConfirmation({ ...options, context: retryContext, confirmation: "CREATE" });
  assert.equal(second.confirmed, true);
});

test("a retry with the sealed state confirms without a second prompt", async () => {
  const codec = createConfirmationCodec(signingKey, tenant);
  const server = new McpServer({ name: "test", version: "1" });
  const options = {
    server, codec, tenant, toolName: "clear_draft", arguments: { draftId: "draft-1" },
    phrase: "CLEAR", summary: "Clear draft draft-1",
  };
  const firstContext = { mcpReq: { method: "tools/call", requestState: () => undefined } };
  const first = await requireDestructiveConfirmation({ ...options, context: firstContext });
  assert.equal(first.response.resultType, "input_required");

  const verified = await codec.verify(first.response.requestState, firstContext);
  const retryContext = { mcpReq: { method: "tools/call", requestState: () => verified } };
  const second = await requireDestructiveConfirmation({ ...options, context: retryContext });
  assert.equal(second.confirmed, true, "asking again would loop until the SDK's max rounds");
});

test("a declined confirmation cancels instead of asking again", async () => {
  const codec = createConfirmationCodec(signingKey, tenant);
  const server = new McpServer({ name: "test", version: "1" });
  const options = {
    server, codec, tenant, toolName: "clear_draft", arguments: { draftId: "draft-1" },
    phrase: "CLEAR", summary: "Clear draft draft-1",
  };
  const firstContext = { mcpReq: { method: "tools/call", requestState: () => undefined } };
  const first = await requireDestructiveConfirmation({ ...options, context: firstContext });
  const verified = await codec.verify(first.response.requestState, firstContext);
  const retryContext = {
    mcpReq: {
      method: "tools/call",
      requestState: () => verified,
      inputResponses: { confirm_destructive_action: { action: "decline" } },
    },
  };
  const second = await requireDestructiveConfirmation({ ...options, context: retryContext });
  assert.equal(second.confirmed, false);
  assert.equal(second.response.isError, true);
  assert.match(second.response.content[0].text, /cancelled/i);
});

test("an elicitation response without its sealed requestState is refused", async () => {
  const codec = createConfirmationCodec(signingKey, tenant);
  const server = new McpServer({ name: "test", version: "1" });
  const decision = await requireDestructiveConfirmation({
    server,
    context: {
      mcpReq: {
        method: "tools/call",
        inputResponses: { confirm_destructive_action: { action: "accept", content: { confirmation: "CLEAR" } } },
        requestState: () => undefined,
      },
    },
    codec, tenant, toolName: "clear_draft", arguments: { draftId: "draft-1" },
    phrase: "CLEAR", summary: "Clear draft draft-1",
  });
  assert.equal(decision.confirmed, false);
  assert.equal(decision.response.isError, true);
});
