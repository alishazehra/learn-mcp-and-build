export const signInPage = `<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign in to Learn MCP</title>
  <style>
    body{font:16px system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;color:#202124}
    label{display:block;margin:1rem 0 .3rem} input{box-sizing:border-box;width:100%;padding:.7rem}
    button{margin:1rem .5rem 0 0;padding:.7rem 1rem} #error{color:#b00020}
  </style>
  <h1>Sign in to Learn MCP</h1>
  <p>Use an email and password, then choose the company for this MCP connection.</p>
  <form id="form">
    <label for="name">Name (for a new account)</label><input id="name" autocomplete="name">
    <label for="email">Email</label><input id="email" type="email" required autocomplete="email">
    <label for="password">Password</label><input id="password" type="password" required autocomplete="current-password">
    <button type="submit" data-mode="signin">Sign in</button>
    <button type="submit" data-mode="signup">Create account</button>
  </form>
  <p id="error" role="alert"></p>
  <script>
    const form = document.querySelector('#form');
    const error = document.querySelector('#error');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const mode = event.submitter?.dataset.mode;
      const endpoint = mode === 'signup' ? '/sign-up/email' : '/sign-in/email';
      const body = {
        email: document.querySelector('#email').value,
        password: document.querySelector('#password').value,
      };
      if (mode === 'signup') body.name = document.querySelector('#name').value;
      error.textContent = '';
      const response = await fetch(endpoint, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        error.textContent = result.message || 'Sign-in failed. Check the details and try again.';
        return;
      }
      const continuation = await fetch('/oauth2/continue', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ postLogin: true, oauth_query: window.location.search.slice(1) }),
      });
      const next = await continuation.json().catch(() => ({}));
      if (!continuation.ok || typeof next.url !== 'string') {
        error.textContent = next.message || 'Could not continue authorization.';
        return;
      }
      window.location.assign(next.url);
    });
  </script>
</html>`;

export const consentPage = `<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Approve MCP access</title>
  <style>
    body{font:16px system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1rem;color:#202124}
    button{margin:1rem .5rem 0 0;padding:.7rem 1rem} #error{color:#b00020}
  </style>
  <h1>Approve MCP access</h1>
  <p><strong id="client"></strong> is requesting access to the company selected for this connection.</p>
  <p>Redirect destination: <code id="redirect"></code></p>
  <h2>Requested permissions</h2><ul id="scopes"></ul>
  <button id="approve">Approve</button><button id="deny">Deny</button>
  <p id="error" role="alert"></p>
  <script>
    const query = new URLSearchParams(window.location.search);
    document.querySelector('#client').textContent = query.get('client_name') || query.get('client_id') || 'This MCP client';
    try { document.querySelector('#redirect').textContent = new URL(query.get('redirect_uri')).hostname; }
    catch { document.querySelector('#redirect').textContent = 'the registered client'; }
    const scopeList = document.querySelector('#scopes');
    for (const scope of (query.get('scope') || '').split(/\\s+/).filter(Boolean)) {
      const item = document.createElement('li'); item.textContent = scope; scopeList.append(item);
    }
    async function decide(accept) {
      const response = await fetch('/oauth2/consent', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accept, oauth_query: window.location.search.slice(1) }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || typeof result.url !== 'string') {
        document.querySelector('#error').textContent = result.message || 'Could not process the consent decision.';
        return;
      }
      window.location.assign(result.url);
    }
    document.querySelector('#approve').addEventListener('click', () => decide(true));
    document.querySelector('#deny').addEventListener('click', () => decide(false));
  </script>
</html>`;

export const selectCompanyPage = `<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Select a company</title>
  <style>
    body{font:16px system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1rem;color:#202124}
    label{display:block;margin:1rem 0 .3rem} select{box-sizing:border-box;width:100%;padding:.7rem}
    button{margin:1rem 0;padding:.7rem 1rem} #error{color:#b00020}
  </style>
  <h1>Select a company</h1>
  <p>Choose the company whose sales data this MCP connection may access.</p>
  <label for="company">Company</label><select id="company"></select>
  <button id="continue">Continue</button>
  <p id="error" role="alert"></p>
  <script>
    const select = document.querySelector('#company');
    const error = document.querySelector('#error');
    async function post(path, body) {
      const response = await fetch(path, { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || 'Request failed.');
      return result;
    }
    async function load() {
      const response = await fetch('/organization/list', { credentials: 'same-origin' });
      const result = await response.json().catch(() => []);
      if (!response.ok || !Array.isArray(result) || result.length === 0) throw new Error('No company membership is available.');
      for (const company of result) {
        const option = document.createElement('option'); option.value = company.id;
        option.textContent = company.name; select.append(option);
      }
    }
    document.querySelector('#continue').addEventListener('click', async () => {
      try {
        await post('/organization/set-active', { organizationId: select.value });
        const result = await post('/oauth2/continue', {
          postLogin: true, oauth_query: window.location.search.slice(1),
        });
        if (typeof result.url !== 'string') throw new Error('Authorization could not continue.');
        window.location.assign(result.url);
      } catch (cause) { error.textContent = cause.message || 'Could not select this company.'; }
    });
    load().catch((cause) => { error.textContent = cause.message || 'Could not load companies.'; });
  </script>
</html>`;

export const plansPage = `<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Stockroom plans</title>
  <style>body{font:16px system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem;color:#202124}h1{margin-bottom:.5rem}table{width:100%;border-collapse:collapse;margin-top:1.5rem}th,td{text-align:left;padding:.5rem;border-bottom:1px solid #ddd}small{color:#555}</style>
  <h1>Stockroom plans</h1>
  <p>To change plan, open your Stockroom connector in Claude or ChatGPT and ask it to upgrade to Pro or Team. Payment happens on Stripe's page, never in this chat.</p>
  <table>
    <tr><th>Plan</th><th>Price</th><th>Calls / month</th><th>Reports / month</th><th>Users</th></tr>
    <tr><td>Free</td><td>$0</td><td>100</td><td>5</td><td>1</td></tr>
    <tr><td>Pro</td><td>$19</td><td>1,000</td><td>50</td><td>5</td></tr>
    <tr><td>Team</td><td>$49</td><td>5,000</td><td>Unlimited</td><td>20</td></tr>
  </table>
  <p><small>Limits reset on the first of each month (UTC). This page never takes payment.</small></p>
</html>`;
