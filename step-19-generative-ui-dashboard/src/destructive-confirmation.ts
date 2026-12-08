import {
  acceptedContent,
  CLIENT_CAPABILITIES_META_KEY,
  createRequestStateCodec,
  inputRequired,
  type CallToolResult,
  type InputRequiredResult,
  type McpServer,
  type ServerContext,
  type RequestStateCodec,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "./tenant";

const confirmationResponseSchema = z.object({
  confirmation: z.string().trim().min(1).max(32),
}).strict();

export type ConfirmationPayload = Readonly<{
  version: 1;
  toolName: string;
  argumentsDigest: string;
  confirmationPhrase: string;
}>;

export type ConfirmationCodec = RequestStateCodec<ConfirmationPayload>;
export const confirmationInputFields = {
  confirmation_token: z.string().min(1).max(2_048).optional(),
  confirmation: z.string().trim().min(1).max(32).optional(),
};

export function withoutConfirmationFields(value: Record<string, unknown>): Record<string, unknown> {
  const { confirmation_token: _token, confirmation: _confirmation, ...actionArguments } = value;
  return actionArguments;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export async function digestConfirmationArguments(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(value)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function createConfirmationCodec(secret: string, tenant: Pick<TenantContext, "orgId" | "userId">): ConfirmationCodec {
  return createRequestStateCodec<ConfirmationPayload>({
    key: secret,
    ttlSeconds: 300,
    // The SDK signs the binding tag; it never puts these identity values on the wire.
    bind: (context) => JSON.stringify([tenant.orgId, tenant.userId, context.mcpReq.method]),
  });
}

export function confirmationPayloadMatches(
  payload: ConfirmationPayload,
  expected: Omit<ConfirmationPayload, "version">,
): boolean {
  return payload.version === 1 && payload.toolName === expected.toolName && payload.argumentsDigest === expected.argumentsDigest &&
    payload.confirmationPhrase === expected.confirmationPhrase;
}

function supportsFormElicitation(server: McpServer, context: ServerContext): boolean {
  const metadata = (context.mcpReq.envelope ?? context.mcpReq._meta) as Record<string, unknown> | undefined;
  const capabilities = metadata?.[CLIENT_CAPABILITIES_META_KEY] as Record<string, unknown> | undefined;
  const elicitation = capabilities?.elicitation;
  if (elicitation && typeof elicitation === "object") {
    const modes = elicitation as Record<string, unknown>;
    return Object.keys(modes).length === 0 || Object.hasOwn(modes, "form");
  }
  return Boolean(server.server.getClientCapabilities()?.elicitation);
}

export type ConfirmationDecision =
  | { confirmed: true }
  | { confirmed: false; response: CallToolResult | InputRequiredResult };

/**
 * Returns an input_required form for capable clients, otherwise a sealed two-call confirmation.
 * The SDK bind covers company/user/request method. Its signed payload carries the tool and the
 * canonical argument digest because ServerContext intentionally does not expose tool arguments.
 */
export async function requireDestructiveConfirmation(options: {
  server: McpServer;
  context: ServerContext;
  codec: ConfirmationCodec;
  tenant: Pick<TenantContext, "orgId" | "userId">;
  toolName: string;
  arguments: unknown;
  phrase: string;
  summary: string;
  confirmationToken?: string;
  confirmation?: string;
}): Promise<ConfirmationDecision> {
  const argumentsDigest = await digestConfirmationArguments(options.arguments);
  const expected = {
    toolName: options.toolName,
    argumentsDigest,
    confirmationPhrase: options.phrase,
  };
  const tokenPayload = options.confirmationToken
    ? await options.codec.verify(options.confirmationToken, options.context).catch(() => undefined)
    : undefined;
  if (options.confirmationToken && !tokenPayload) {
    return { confirmed: false, response: confirmationFailure("Confirmation is invalid or expired. Start again.") };
  }
  const payload = tokenPayload ?? options.context.mcpReq.requestState<ConfirmationPayload>();

  if (payload && !confirmationPayloadMatches(payload, expected)) {
    return { confirmed: false, response: confirmationFailure("Confirmation is invalid, expired, or belongs to a different request.") };
  }

  // The sealed payload proves the round trip; typing the phrase proves the
  // human meant it. The payload may come back as a tool argument or as the
  // requestState the client echoes on retry, so accept either.
  if (payload && options.confirmation !== undefined) {
    if (options.confirmation !== options.phrase) {
      return { confirmed: false, response: confirmationFailure(`Type ${options.phrase} exactly to confirm. No change was made.`) };
    }
    return { confirmed: true };
  }

  const suppliedRoundTripResponse = options.context.mcpReq.inputResponses?.confirm_destructive_action !== undefined ||
    options.context.mcpReq.droppedInputResponseKeys?.includes("confirm_destructive_action") === true;
  if (!payload && suppliedRoundTripResponse) {
    return { confirmed: false, response: confirmationFailure("Confirmation state is missing or invalid. Start the action again.") };
  }

  if (payload) {
    const accepted = acceptedContent(options.context.mcpReq.inputResponses, "confirm_destructive_action", confirmationResponseSchema);
    if (accepted?.confirmation === options.phrase) return { confirmed: true };
    const response = options.context.mcpReq.inputResponses?.confirm_destructive_action;
    if (response && typeof response === "object" && "action" in response &&
        (response.action === "decline" || response.action === "cancel")) {
      return { confirmed: false, response: confirmationFailure("Action cancelled. No change was made.") };
    }
    // Re-issue a fresh short-lived state if the client submitted invalid or no form input.
    // Never ask for elicitation here: a client that did not declare it must only get requestState.
    if (!supportsFormElicitation(options.server, options.context)) {
      const requestState = await options.codec.mint({ version: 1, ...expected }, options.context);
      return { confirmed: false, response: inputRequired({ requestState }) };
    }
    return { confirmed: false, response: await confirmationPrompt(options, expected) };
  }

  if (options.confirmation !== undefined) {
    return { confirmed: false, response: confirmationFailure("A valid confirmation token is required. No change was made.") };
  }
  if (!supportsFormElicitation(options.server, options.context)) {
    // Clients without elicitation still get the sealed state as the standard
    // requestState field, which they echo back on the retry, instead of a
    // token hidden in structuredContent that the model may never see.
    const requestState = await options.codec.mint({ version: 1, ...expected }, options.context);
    return {
      confirmed: false,
      response: inputRequired({ requestState }),
    };
  }
  return { confirmed: false, response: await confirmationPrompt(options, expected) };
}

async function confirmationPrompt(
  options: Parameters<typeof requireDestructiveConfirmation>[0],
  expected: Omit<ConfirmationPayload, "version">,
) {
  const requestState = await options.codec.mint({ version: 1, ...expected }, options.context);
  const phrase = options.phrase;
  const schema = z.object({
    confirmation: z.string().trim().min(phrase.length).max(phrase.length),
  });
  return inputRequired({
    inputRequests: {
      confirm_destructive_action: inputRequired.elicit({
        mode: "form",
        message: `${options.summary} Type ${phrase} exactly to confirm.`,
        requestedSchema: schema,
      }),
    },
    requestState,
  });
}

function confirmationFailure(message: string) {
  return confirmationResult({ confirmationRequired: false, error: message }, message, true);
}

function confirmationResult(structuredContent: Record<string, unknown>, message: string, isError = false) {
  return {
    content: [{ type: "text" as const, text: message }],
    structuredContent,
    ...(isError ? { isError: true } : {}),
  };
}
