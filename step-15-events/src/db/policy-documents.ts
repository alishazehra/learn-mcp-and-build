import { z } from "zod";
import type { QueryClient } from "./index";
import { EMBEDDING_DIMENSIONS, vectorLiteral } from "../embeddings.ts";

export const addPolicyDocumentInput = z.object({
  name: z.string().trim().min(1).max(160),
  content: z.string().trim().min(1).max(20_000),
}).strict();

export type PolicyPassageInput = { line: number; content: string };

export function splitPolicyRules(content: string): PolicyPassageInput[] {
  if (content.length > 20_000) throw new Error("Policy document exceeds the 20,000-character limit.");
  const passages = content.split(/\r?\n/)
    .map((line, index) => ({ line: index + 1, content: line.trim() }))
    .filter((passage) => passage.content.length > 0);
  if (passages.length === 0) throw new Error("Policy document must contain at least one rule.");
  if (passages.length > 100) throw new Error("Policy document cannot contain more than 100 rules.");
  if (passages.some((passage) => passage.content.length > 1_200)) {
    throw new Error("Each policy rule must be 1,200 characters or fewer.");
  }
  return passages;
}

export async function replacePolicyDocumentForTenant(
  client: QueryClient,
  orgId: string,
  name: string,
  passages: readonly PolicyPassageInput[],
  embeddings: readonly (readonly number[])[],
): Promise<{ documentId: string; passageCount: number }> {
  if (passages.length === 0 || passages.length !== embeddings.length) {
    throw new Error("Every policy rule must have exactly one embedding.");
  }
  if (embeddings.some((embedding) => embedding.length !== EMBEDDING_DIMENSIONS || !embedding.every(Number.isFinite))) {
    throw new Error(`Every policy vector must contain ${EMBEDDING_DIMENSIONS} finite numbers.`);
  }

  await client.query("DELETE FROM policy_documents WHERE org_id = $1 AND name = $2", [orgId, name]);
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO policy_documents (org_id, name) VALUES ($1, $2) RETURNING id`,
    [orgId, name],
  );
  const documentId = inserted.rows[0]?.id;
  if (!documentId) throw new Error("Policy document could not be stored.");

  const values: unknown[] = [];
  const rows = passages.map((passage, index) => {
    const start = values.length;
    values.push(orgId, documentId, passage.line, passage.content, vectorLiteral(embeddings[index]));
    return `($${start + 1}, $${start + 2}, $${start + 3}, $${start + 4}, $${start + 5}::vector)`;
  });
  await client.query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ${rows.join(", ")}`,
    values,
  );
  return { documentId, passageCount: passages.length };
}
