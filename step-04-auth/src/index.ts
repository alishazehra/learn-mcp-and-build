import { env as workerEnv } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createAuth, mcpResource, type AuthEnv } from "./auth";
import { consentPage, selectCompanyPage, signInPage } from "./auth-pages";
import {
  createNote,
  deleteNote,
  isUuid,
  listCompanyMembers,
  listNoteResources,
  listNotes,
  readNote,
  resolveTenantIdentity,
  type NoteIdentity,
} from "./tenant-data";

type Env = AuthEnv & { NOTES: KVNamespace };
const workerEnvTyped = workerEnv as unknown as Env;

const idSchema = z.string().uuid();
const noteOutputSchema = z.object({
  id: idSchema,
  title: z.string(),
  content: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
const noteSummarySchema = z.object({
  id: idSchema,
  title: z.string(),
  created_at: z.string().datetime(),
});

function identityFromAuthInfo(extra: unknown): NoteIdentity {
  if (typeof extra !== "object" || extra === null || Array.isArray(extra)) {
    throw new Error("Authenticated tenant identity is missing.");
  }
  const value = extra as Record<string, unknown>;
  if (typeof value.userId !== "string" || typeof value.organizationId !== "string" ||
      (value.role !== "member" && value.role !== "admin")) {
    throw new Error("Authenticated tenant identity is invalid.");
  }
  return { userId: value.userId, organizationId: value.organizationId, role: value.role };
}

function createServer(identity: NoteIdentity): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-04", version: "1.0.0" });

  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description: "List this user's note IDs, titles, and timestamps without contents. Pass a returned cursor to continue a longer list.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(20)
          .describe("Maximum notes to return; defaults to 20 and cannot exceed 50."),
        cursor: z.string().min(1).max(2048).optional()
          .describe("Pagination cursor from the previous list_notes result."),
      }),
      outputSchema: z.object({ notes: z.array(noteSummarySchema), nextCursor: z.string().optional() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ limit, cursor }) => {
      const result = await listNotes(workerEnvTyped.NOTES, identity, limit, cursor);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        structuredContent: result,
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get a note",
      description: "Read the full title and content of one of your notes by UUID. Use list_notes to find an unknown UUID.",
      inputSchema: z.object({ id: idSchema.describe("The UUID returned when the note was created or listed.") }),
      outputSchema: noteOutputSchema.pick({ id: true, title: true, content: true }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ id }) => {
      const note = await readNote(workerEnvTyped.NOTES, identity, id);
      if (!note) {
        return {
          isError: true,
          content: [{ type: "text", text: `Note ${id} was not found in your company. Call list_notes to find an existing UUID.` }],
        };
      }
      const result = { id: note.id, title: note.title, content: note.content };
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], structuredContent: result };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create a note",
      description: "Save a note in your company and user's private notes. The result includes its UUID for later retrieval or deletion.",
      inputSchema: z.object({
        title: z.string().trim().min(1).max(120).describe("Note title, 1–120 characters after trimming."),
        content: z.string().min(1).max(5000).describe("Note body, 1–5,000 characters."),
      }),
      outputSchema: noteOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ title, content }) => {
      const note = await createNote(workerEnvTyped.NOTES, identity, title, content);
      mcpHandler.notify.resourcesChanged();
      return {
        content: [{ type: "text", text: `Created note “${note.title}” with ID ${note.id}.` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description: "Permanently remove one of your notes by UUID. Use list_notes first if its UUID is unknown.",
      inputSchema: z.object({ id: idSchema.describe("The UUID returned when the note was created or listed.") }),
      outputSchema: z.object({ id: idSchema, deleted: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ id }) => {
      const deleted = await deleteNote(workerEnvTyped.NOTES, identity, id);
      if (!deleted) {
        return {
          isError: true,
          content: [{ type: "text", text: `Note ${id} was not found in your company. Call list_notes to find an existing UUID.` }],
        };
      }
      mcpHandler.notify.resourcesChanged();
      const result = { id, deleted: true };
      return { content: [{ type: "text", text: `Deleted note ${id}.` }], structuredContent: result };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description: "List people in the company selected for this connection. Company admins only; identity comes from the verified access token.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(z.object({
          userId: z.string(), name: z.string(), email: z.string(), role: z.string(), createdAt: z.number(),
        })),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      const result = await listCompanyMembers(workerEnvTyped.AUTH_DB, identity);
      if ("isError" in result) return { isError: true, content: [{ type: "text", text: result.message }] };
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], structuredContent: result };
    },
  );

  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => ({ resources: await listNoteResources(workerEnvTyped.NOTES, identity) }),
    }),
    {
      title: "Notes",
      description: "Read one of this user's notes by its UUID.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const id = variables.id;
      if (!isUuid(id)) throw new ResourceNotFoundError(uri.href);
      const note = await readNote(workerEnvTyped.NOTES, identity, id);
      if (!note) throw new ResourceNotFoundError(uri.href);
      return {
        contents: [{
          uri: uri.href,
          mimeType: "text/markdown",
          text: `# ${note.title}\n\n- id: ${note.id}\n- created_at: ${note.createdAt}\n\n${note.content}`,
        }],
      };
    },
  );

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize notes",
      description: "Summarize your saved notes, optionally focusing on a tag or topic.",
      argsSchema: z.object({
        tag: z.string().max(80).optional().describe("Optional tag or topic to focus the summary on."),
      }),
    },
    ({ tag }) => ({
      messages: [{
        role: "user",
        content: {
          type: "text",
          text: [
            "Summarize the user's saved notes. Start with list_notes, follow every returned cursor, then read relevant notes with get_note or their note://{id} resources before writing the summary.",
            tag
              ? `Focus on notes related to "${tag}". This server has no formal tag metadata, so treat the argument as a topic to match against note titles and contents. Say when no matching notes are found.`
              : "Cover the notes you find, grouping related points and preserving important decisions and action items.",
            "Base the summary only on retrieved notes, and mention note titles when useful. Do not create or change notes.",
          ].join("\n\n"),
        },
      }],
    }),
  );

  return server;
}

const mcpHandler = createMcpHandler(
  ({ authInfo }) => createServer(identityFromAuthInfo(authInfo?.extra)),
  { route: "/mcp", legacy: "reject" },
);

function toAuthInfo(request: Request, claims: Record<string, unknown>, identity: NoteIdentity, resource: string) {
  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.replace(/^Bearer\s+/i, "");
  const scope = typeof claims.scope === "string" ? claims.scope.split(/\s+/).filter(Boolean) : [];
  const clientId = typeof claims.azp === "string"
    ? claims.azp
    : typeof claims.client_id === "string" ? claims.client_id : "mcp-client";
  return {
    token,
    clientId,
    scopes: scope,
    ...(typeof claims.exp === "number" ? { expiresAt: claims.exp } : {}),
    resource: new URL(resource),
    extra: identity,
  };
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const auth = createAuth(env);
    if (url.pathname === "/sign-in" && request.method === "GET") {
      return new Response(signInPage, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (url.pathname === "/consent" && request.method === "GET") {
      return new Response(consentPage, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (url.pathname === "/select-company" && request.method === "GET") {
      return new Response(selectCompanyPage, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (url.pathname !== "/mcp") return auth.handler(request);
    if (request.method === "OPTIONS") return mcpHandler(request, env, ctx);
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "POST, OPTIONS" } });
    }

    const resource = mcpResource(env);
    const protectedHandler = requireMcpAuth(
      auth,
      async (authenticatedRequest, claims) => {
        const identity = await resolveTenantIdentity(env.AUTH_DB, claims);
        if (!identity) {
          return Response.json({ error: "The access token has no current membership in its selected company." }, { status: 403 });
        }
        return mcpHandler.fetch(authenticatedRequest, {
          authInfo: toAuthInfo(authenticatedRequest, claims, identity, resource),
        });
      },
      { resource },
    );
    return protectedHandler(request);
  },
} satisfies ExportedHandler<Env>;
