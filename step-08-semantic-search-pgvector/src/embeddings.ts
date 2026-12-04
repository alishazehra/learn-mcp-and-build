export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;

export type EmbeddingRuntime = {
  AI: {
    run(model: string, input: { text: string | string[] }): Promise<unknown>;
  };
  EMBEDDING_MODE?: string;
};

export function validateEmbeddings(value: unknown, expectedCount: number): number[][] {
  if (typeof value !== "object" || value === null || !("data" in value)) {
    throw new Error("Workers AI returned an invalid embedding response.");
  }
  const data = (value as { data?: unknown }).data;
  if (!Array.isArray(data) || data.length !== expectedCount) {
    throw new Error("Workers AI returned an unexpected number of embeddings.");
  }
  const vectors = data.map((vector) => {
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS ||
        !vector.every((item) => typeof item === "number" && Number.isFinite(item))) {
      throw new Error(`Every embedding must contain exactly ${EMBEDDING_DIMENSIONS} finite numbers.`);
    }
    return vector as number[];
  });
  const shape = (value as { shape?: unknown }).shape;
  if (Array.isArray(shape) && (shape.length !== 2 || shape[0] !== expectedCount || shape[1] !== EMBEDDING_DIMENSIONS)) {
    throw new Error("Workers AI returned an embedding shape that does not match the input.");
  }
  return vectors;
}

/** A repeatable lexical feature vector for tests; production always uses BGE-M3. */
export function deterministicTestEmbedding(text: string): number[] {
  const vector = Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const terms = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const features = [...terms, ...terms.slice(0, -1).map((term, index) => `${term}_${terms[index + 1]}`)];
  for (const feature of features) {
    let hash = 2166136261;
    for (let index = 0; index < feature.length; index += 1) {
      hash ^= feature.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    const slot = (hash >>> 0) % EMBEDDING_DIMENSIONS;
    vector[slot] += (hash & 1) === 0 ? 1 : -1;
  }
  const magnitude = Math.sqrt(vector.reduce((sum, component) => sum + component * component, 0));
  if (magnitude === 0) vector[0] = 1;
  else for (let index = 0; index < vector.length; index += 1) vector[index] /= magnitude;
  return vector;
}

export async function embedTexts(runtime: EmbeddingRuntime, texts: readonly string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (texts.some((text) => text.trim().length === 0)) throw new Error("Embedding input must not be empty.");
  if (runtime.EMBEDDING_MODE === "test") return texts.map(deterministicTestEmbedding);
  if (runtime.EMBEDDING_MODE && runtime.EMBEDDING_MODE !== "workers-ai") {
    throw new Error("Unknown embedding mode.");
  }
  const response = await runtime.AI.run(EMBEDDING_MODEL, { text: [...texts] });
  return validateEmbeddings(response, texts.length);
}

export function vectorLiteral(vector: readonly number[]): string {
  if (vector.length !== EMBEDDING_DIMENSIONS || !vector.every(Number.isFinite)) {
    throw new Error(`A vector must contain exactly ${EMBEDDING_DIMENSIONS} finite numbers.`);
  }
  return `[${vector.join(",")}]`;
}
