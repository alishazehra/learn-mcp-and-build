import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deterministicTestEmbedding, EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from "../src/embeddings.ts";

const dataPath = fileURLToPath(new URL("../evals/retrieval.json", import.meta.url));
const dataset = JSON.parse(readFileSync(dataPath, "utf8"));
const measured = process.argv.includes("--measured");

function readLocalVar(name) {
  const varsPath = fileURLToPath(new URL("../.dev.vars", import.meta.url));
  let vars;
  try { vars = readFileSync(varsPath, "utf8"); } catch { return undefined; }
  return vars.split(/\r?\n/).find((line) => line.startsWith(`${name}=`))
    ?.slice(name.length + 1).trim()
    .replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted);
}

async function measuredEmbeddings(texts) {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID ?? readLocalVar("CLOUDFLARE_ACCOUNT_ID");
  const token = process.env.WORKERS_AI_API_TOKEN ?? readLocalVar("WORKERS_AI_API_TOKEN");
  if (!accountId || !token) {
    throw new Error("Measured eval needs CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN in the environment or ignored .dev.vars.");
  }
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBEDDING_MODEL}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text: texts }),
  });
  if (!response.ok) throw new Error(`Workers AI embedding request failed with HTTP ${response.status}.`);
  const payload = await response.json();
  const data = payload?.result?.data;
  if (!Array.isArray(data) || data.length !== texts.length ||
      data.some((vector) => !Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS || !vector.every(Number.isFinite))) {
    throw new Error("Workers AI returned an invalid embedding batch.");
  }
  return data;
}

function cosineSimilarity(left, right) {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] * left[index];
    rightNorm += right[index] * right[index];
  }
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

const entries = [];
for (const company of dataset.companies) {
  const passages = company.documents.flatMap((document) => document.passages.map((passage) => ({
    companyId: company.id,
    document: document.name,
    line: passage.line,
    content: passage.content,
  })));
  for (const question of company.questions) entries.push({ company, question, passages });
}

const allTexts = [...new Set(entries.flatMap(({ question, passages }) => [
  question.query,
  ...passages.map((passage) => passage.content),
]))];
const vectors = measured ? await measuredEmbeddings(allTexts) : allTexts.map(deterministicTestEmbedding);
const vectorByText = new Map(allTexts.map((text, index) => [text, vectors[index]]));

let foundInTopThree = 0;
let answeredCount = 0;
let correctAbstentions = 0;
let abstainCount = 0;
for (const { company, question, passages } of entries) {
  const ranked = passages.map((passage) => ({
    ...passage,
    similarity: cosineSimilarity(vectorByText.get(question.query), vectorByText.get(passage.content)),
  })).sort((left, right) => right.similarity - left.similarity || left.document.localeCompare(right.document) || left.line - right.line);
  const topThree = ranked.slice(0, 3);
  if (question.expected === "abstain") {
    abstainCount += 1;
    if (!ranked.some((result) => result.similarity >= dataset.threshold)) correctAbstentions += 1;
  } else {
    answeredCount += 1;
    if (topThree.some((result) => result.document === question.expected.document && result.line === question.expected.line)) {
      foundInTopThree += 1;
    }
  }
}

console.log(`Retrieval eval (${measured ? `measured: ${EMBEDDING_MODEL}` : "deterministic test embedder"})`);
console.log(`Threshold: ${dataset.threshold.toFixed(2)}`);
console.log(`Found expected document + line in top three: ${foundInTopThree}/${answeredCount}`);
console.log(`Correct off-topic abstentions: ${correctAbstentions}/${abstainCount}`);
if (foundInTopThree < dataset.minimumFoundInTopThree || correctAbstentions < dataset.minimumCorrectAbstentions) {
  console.error(`FAIL: minimums are ${dataset.minimumFoundInTopThree} top-three hits and ${dataset.minimumCorrectAbstentions} correct abstentions.`);
  process.exitCode = 1;
} else {
  console.log("PASS");
}
