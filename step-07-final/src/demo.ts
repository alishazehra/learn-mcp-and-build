export const demoHtml = String.raw`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Stockroom MCP demo</title>
  <style>
    :root { color-scheme: light dark; font: 16px/1.5 system-ui, sans-serif; }
    body { max-width: 820px; margin: 3rem auto; padding: 0 1.25rem; }
    h1, h2 { line-height: 1.15; }
    label { display: block; margin-top: 1rem; font-weight: 650; }
    input, select, textarea, button { box-sizing: border-box; width: 100%; margin-top: .35rem; padding: .7rem; font: inherit; }
    textarea { min-height: 7rem; font-family: ui-monospace, monospace; }
    button { cursor: pointer; font-weight: 650; }
    button:disabled { cursor: wait; opacity: .65; }
    .card { margin: 1.5rem 0; padding: 1.25rem; border: 1px solid color-mix(in srgb, CanvasText 25%, Canvas); border-radius: .7rem; }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: .75rem; }
    .hint { opacity: .75; }
    pre { overflow: auto; padding: 1rem; border-radius: .5rem; background: color-mix(in srgb, CanvasText 8%, Canvas); white-space: pre-wrap; }
    #auth-status, #tool-status { min-height: 1.5rem; }
    [hidden] { display: none !important; }
    @media (max-width: 540px) { .row { grid-template-columns: 1fr; } body { margin-top: 1.5rem; } }
  </style>
</head>
<body>
  <h1>Stockroom MCP demo</h1>
  <p>Create an account or sign in. The demo will authorize itself with the MCP server and load the available tools.</p>
  <section class="card" aria-labelledby="auth-title">
    <h2 id="auth-title">Sign in to Stockroom</h2>
    <form id="auth-form">
      <input id="auth-mode" type="hidden" value="signin">
      <div id="name-field" hidden><label for="name">Name</label><input id="name" name="name" autocomplete="name" maxlength="100"></div>
      <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required maxlength="320">
      <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required minlength="8" maxlength="128">
      <button id="auth-submit" type="submit">Sign in</button>
    </form>
    <button id="auth-toggle" type="button">New here? Create an account</button>
    <p id="auth-status" role="status" aria-live="polite"></p>
  </section>
  <section id="consent-card" class="card" hidden aria-labelledby="consent-title">
    <h2 id="consent-title">Authorize Stockroom MCP</h2>
    <p id="consent-details"></p>
    <button id="consent-accept" type="button">Authorize / Allow</button>
  </section>
  <section id="tools-card" class="card" aria-labelledby="tools-title">
    <h2 id="tools-title">Try the MCP tools</h2>
    <p class="hint">The demo exchanges an OAuth code automatically. Its short-lived access token stays in this browser tab and is never shown here.</p>
    <button id="authorize" type="button">Authorize / Allow</button>
    <button id="seed-demo" type="button">Seed demo data</button>
    <div class="row"><button id="load" type="button">Load tools</button><button id="call" type="button" disabled>Call selected tool</button></div>
    <label for="tool">Tool</label><select id="tool"><option value="">Load tools first</option></select>
    <label for="args">Arguments (JSON)</label><textarea id="args" spellcheck="false">{}</textarea>
    <p id="tool-status" role="status" aria-live="polite"></p>
    <h3>Response</h3><pre id="result">No request yet.</pre>
  </section>
  <script src="/demo-client.js" defer></script>
</body>
</html>`;
