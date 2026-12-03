export type NoteIdentity = {
  userId: string;
  organizationId: string;
  role: "member" | "admin";
};

export type Note = {
  id: string;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
};

export type NoteMetadata = Pick<Note, "title" | "createdAt" | "updatedAt">;

type VerifiedClaims = { sub?: unknown; reference_id?: unknown };
type MembershipDatabase = Pick<D1Database, "prepare">;

export const notePrefix = (identity: NoteIdentity) =>
  `org:${identity.organizationId}:user:${identity.userId}:note:`;

export const noteKey = (identity: NoteIdentity, id: string) =>
  `${notePrefix(identity)}${id}`;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export async function resolveTenantIdentity(
  database: MembershipDatabase,
  claims: VerifiedClaims,
): Promise<NoteIdentity | null> {
  if (typeof claims.sub !== "string" || typeof claims.reference_id !== "string") return null;

  const membership = await database
    .prepare("SELECT role FROM member WHERE user_id = ?1 AND organization_id = ?2 LIMIT 1")
    .bind(claims.sub, claims.reference_id)
    .first<{ role: string }>();
  if (!membership) return null;

  const roles = membership.role.split(",").map((role) => role.trim().toLowerCase());
  const role = roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
  return { userId: claims.sub, organizationId: claims.reference_id, role };
}

export async function listNotes(
  notes: KVNamespace,
  identity: NoteIdentity,
  limit: number,
  cursor?: string,
) {
  const prefix = notePrefix(identity);
  const page = await notes.list<NoteMetadata>({ prefix, limit, cursor });
  const listed = await Promise.all(page.keys.map(async (entry) => {
    const metadata = entry.metadata ?? await notes.get<Note>(entry.name, "json");
    if (!metadata) return null;
    return {
      id: entry.name.slice(prefix.length),
      title: metadata.title,
      created_at: metadata.createdAt,
    };
  }));
  return {
    notes: listed.filter((note) => note !== null),
    nextCursor: page.list_complete ? undefined : page.cursor,
  };
}

export async function listNoteResources(notes: KVNamespace, identity: NoteIdentity) {
  const resources: Array<{ uri: string; name: string; description: string; mimeType: string }> = [];
  let cursor: string | undefined;
  const prefix = notePrefix(identity);
  do {
    const page = await notes.list<NoteMetadata>({ prefix, limit: 1000, cursor });
    const listed = await Promise.all(page.keys.map(async (entry) => {
      const metadata = entry.metadata ?? await notes.get<Note>(entry.name, "json");
      if (!metadata) return null;
      const id = entry.name.slice(prefix.length);
      return {
        uri: `note://${id}`,
        name: metadata.title,
        description: `Note created ${metadata.createdAt}.`,
        mimeType: "text/markdown",
      };
    }));
    resources.push(...listed.filter((resource) => resource !== null));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return resources;
}

export async function readNote(notes: KVNamespace, identity: NoteIdentity, id: string) {
  return notes.get<Note>(noteKey(identity, id), "json");
}

export async function createNote(
  notes: KVNamespace,
  identity: NoteIdentity,
  title: string,
  content: string,
): Promise<Note> {
  const now = new Date().toISOString();
  const note: Note = { id: crypto.randomUUID(), title: title.trim(), content, createdAt: now, updatedAt: now };
  const metadata: NoteMetadata = { title: note.title, createdAt: now, updatedAt: now };
  await notes.put(noteKey(identity, note.id), JSON.stringify(note), { metadata });
  return note;
}

export async function deleteNote(notes: KVNamespace, identity: NoteIdentity, id: string) {
  const key = noteKey(identity, id);
  if (await notes.get(key, "text") === null) return false;
  await notes.delete(key);
  return true;
}

export type CompanyMember = {
  userId: string;
  name: string;
  email: string;
  role: string;
  createdAt: number;
};

export async function listCompanyMembers(
  database: MembershipDatabase,
  identity: NoteIdentity,
): Promise<{ members: CompanyMember[] } | { isError: true; message: string }> {
  if (identity.role !== "admin") {
    return { isError: true, message: "403 Forbidden: list_company_members requires the company admin role." };
  }
  const result = await database
    .prepare(
      `SELECT member.user_id AS userId, user.name, user.email, member.role, member.created_at AS createdAt
       FROM member
       JOIN user ON user.id = member.user_id
       WHERE member.organization_id = ?1
       ORDER BY user.name
       LIMIT 100`,
    )
    .bind(identity.organizationId)
    .all<CompanyMember>();
  return { members: result.results };
}
