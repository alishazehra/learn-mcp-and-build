// Creates the Stripe test-mode products and monthly prices for the paid plans,
// then prints the SQL that stores their price IDs in the Neon plans table.
// Usage: node scripts/stripe-setup.mjs   (needs STRIPE_SECRET_KEY)
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const varsPath = fileURLToPath(new URL("../.dev.vars", import.meta.url));
const vars = existsSync(varsPath) ? readFileSync(varsPath, "utf8") : "";
function setting(name) {
  return process.env[name] ?? vars.split(/\r?\n/)
    .find((line) => line.startsWith(`${name}=`))
    ?.slice(name.length + 1).trim()
    .replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted);
}

const key = setting("STRIPE_SECRET_KEY");
if (!key || key.startsWith("replace-with")) {
  throw new Error("Set STRIPE_SECRET_KEY (test mode) in the environment or ignored .dev.vars first.");
}

const plans = [
  { code: "pro", product: "Stockroom Pro", amount: 1900, lookup: "stockroom_pro_monthly" },
  { code: "team", product: "Stockroom Team", amount: 4900, lookup: "stockroom_team_monthly" },
];

async function stripe(method, path, form) {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    ...(form ? { body: form.toString() } : {}),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(`Stripe ${method} ${path} failed: ${payload?.error?.message ?? response.status}`);
  return payload;
}

async function productFor(name) {
  const existing = await stripe("GET", "products?active=true&limit=100");
  const found = existing.data?.find((product) => product.name === name);
  if (found) return found;
  return stripe("POST", "products", new URLSearchParams({ name }));
}

const results = {};
for (const plan of plans) {
  const prices = await stripe("GET", `prices?active=true&lookup_keys[]=${encodeURIComponent(plan.lookup)}`);
  let price = prices.data?.[0];
  if (!price) {
    const product = await productFor(plan.product);
    price = await stripe("POST", "prices", new URLSearchParams({
      product: product.id,
      currency: "usd",
      unit_amount: String(plan.amount),
      "recurring[interval]": "month",
      lookup_key: plan.lookup,
      nickname: `${plan.product} monthly`,
    }));
  }
  results[plan.code] = price.id;
  console.log(`${plan.code}: ${price.id}`);
}

console.log("\nStore these in Neon (staging or production as appropriate):");
for (const [code, priceId] of Object.entries(results)) {
  console.log(`UPDATE plans SET stripe_price_id = '${priceId}', updated_at = now() WHERE code = '${code}';`);
}
console.log("\nCheckout sessions are created by the server per company; there is no static checkout link to copy.");
