import { describe, expect, it, vi } from "vitest";
import {
  createNote,
  listCompanyMembers,
  listNotes,
  readNote,
  resolveTenantIdentity,
  type NoteIdentity,
} from "../src/tenant-data";
import { selectedOrganizationClaim } from "../src/oauth-claims";

function memoryKv(): KVNamespace {
  const entries = new Map<string, { value: string; metadata?: unknown }>();
  const kv = {
    async put(key: string, value: string, options?: { metadata?: unknown }) {
      entries.set(key, { value, metadata: options?.metadata });
    },
    async get(key: string, type?: string) {
      const entry = entries.get(key);
      if (!entry) return null;
      return type === "json" ? JSON.parse(entry.value) : entry.value;
    },
    async list(options: { prefix?: string; limit?: number; cursor?: string }) {
      const keys = [...entries.entries()]
        .filter(([key]) => key.startsWith(options.prefix ?? ""))
        .slice(0, options.limit ?? 1000)
        .map(([name, entry]) => ({ name, metadata: entry.metadata }));
      return { keys, list_complete: true, cacheStatus: null };
    },
    async delete(key: string) { entries.delete(key); },
  };
  return kv as unknown as KVNamespace;
}

const userA: NoteIdentity = { userId: "user-a", organizationId: "company-a", role: "member" };
const userB: NoteIdentity = { userId: "user-b", organizationId: "company-a", role: "member" };

describe("Step 04 tenant authorization", () => {
  it("places the selected organization in Better Auth's access-token claims", () => {
    expect(selectedOrganizationClaim("company-a")).toEqual({ reference_id: "company-a" });
    expect(selectedOrganizationClaim(undefined)).toEqual({});
  });

  it("keeps a user's notes private from another user in the same company", async () => {
    const kv = memoryKv();
    const note = await createNote(kv, userA, "Private", "Only user A can read this.");

    expect(await readNote(kv, userA, note.id)).toEqual(note);
    expect(await readNote(kv, userB, note.id)).toBeNull();
    expect((await listNotes(kv, userB, 20)).notes).toEqual([]);
  });

  it("resolves the selected company from claims and re-reads its current role", async () => {
    let role = "member";
    const first = vi.fn(() => Promise.resolve({ role }));
    const database = {
      prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first })) })),
    } as unknown as D1Database;
    const claims = { sub: "user-a", reference_id: "company-a" };

    expect(await resolveTenantIdentity(database, claims)).toEqual({ ...userA });
    role = "admin";
    expect(await resolveTenantIdentity(database, claims)).toEqual({ ...userA, role: "admin" });
    expect(first).toHaveBeenCalledTimes(2);
    expect(await resolveTenantIdentity(database, { sub: "user-a" })).toBeNull();
  });

  it("rejects a member before querying company members", async () => {
    const prepare = vi.fn();
    const result = await listCompanyMembers({ prepare } as unknown as D1Database, userA);
    expect(result).toEqual({
      isError: true,
      message: "403 Forbidden: list_company_members requires the company admin role.",
    });
    expect(prepare).not.toHaveBeenCalled();
  });
});
