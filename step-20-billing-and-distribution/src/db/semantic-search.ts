import type { QueryClient } from "./index";
import { vectorLiteral } from "../embeddings.ts";

export type SimilarityRow = { similarity: number | string };

function assertSearchLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > 5) throw new Error("Search limit must be between 1 and 5.");
}

export function buildFindProductsQuery(orgId: string, embedding: readonly number[], limit: number) {
  assertSearchLimit(limit);
  return {
    text: `SELECT id, sku, name, description, unit_price AS "unitPrice",
                  1 - (description_embedding <=> $2::vector) AS similarity
           FROM products
           WHERE org_id = $1 AND description_embedding IS NOT NULL
           ORDER BY description_embedding <=> $2::vector, id
           LIMIT $3`,
    values: [orgId, vectorLiteral(embedding), limit],
  };
}

export function buildSearchPolicyQuery(orgId: string, embedding: readonly number[], limit = 3) {
  assertSearchLimit(limit);
  return {
    text: `SELECT documents.name AS "documentName", passages.line,
                  passages.content, 1 - (passages.embedding <=> $2::vector) AS similarity
           FROM policy_passages AS passages
           JOIN policy_documents AS documents
             ON documents.org_id = passages.org_id AND documents.id = passages.document_id
           WHERE passages.org_id = $1
             AND documents.org_id = $1
           ORDER BY passages.embedding <=> $2::vector, passages.document_id, passages.line
           LIMIT $3`,
    values: [orgId, vectorLiteral(embedding), limit],
  };
}

export async function findProductsForTenant(
  client: QueryClient,
  orgId: string,
  embedding: readonly number[],
  limit: number,
) {
  const query = buildFindProductsQuery(orgId, embedding, limit);
  const response = await client.query(query.text, query.values);
  return response.rows.map((row) => ({ ...row, unitPrice: Number(row.unitPrice), similarity: Number(row.similarity) }));
}

export async function searchPolicyForTenant(
  client: QueryClient,
  orgId: string,
  embedding: readonly number[],
  limit = 3,
) {
  const query = buildSearchPolicyQuery(orgId, embedding, limit);
  const response = await client.query(query.text, query.values);
  return response.rows.map((row) => ({ ...row, similarity: Number(row.similarity) }));
}
