#!/usr/bin/env node
'use strict';
// Internal-only bootstrap. Reuses existing administrators; never resets a
// password, changes existing users, or enables public registration.
const root = process.env.TRACCAR_INTERNAL_URL || 'http://traccar:8082';
const email = process.env.TRACCAR_ADMIN_EMAIL;
const password = process.env.TRACCAR_ADMIN_PASSWORD;

async function main() {
  if (!email || !password || password.length < 32) {
    throw new Error('Traccar requires provisioned independent administrator credentials.');
  }
  let cookie = '';

  async function request(path, method = 'GET', data, form = false) {
    const response = await fetch(root + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(data ? { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' } : {}),
      },
      body: data ? (form ? new URLSearchParams(data).toString() : JSON.stringify(data)) : undefined,
    });
    const setCookies = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie') || ''];
    const session = setCookies
      .map((entry) => entry.split(';')[0])
      .find((entry) => entry.startsWith('JSESSIONID='));
    if (session) cookie = session;
    if (!response.ok) {
      const error = new Error('Traccar bootstrap rejected HTTP ' + response.status);
      error.status = response.status;
      throw error;
    }
    return response.status === 204 ? null : response.json();
  }

  async function serverInformation() {
    // Anonymous /api/server is available on the initial onboarding path.
    // An installed Traccar may require a valid session for the same endpoint.
    return request('/api/server');
  }

  let authenticated = false;
  let initialStatus = 0;
  for (let n = 0; n < 40; n++) {
    try {
      await request('/api/session', 'POST', { email, password }, true);
      authenticated = true;
      break;
    } catch (error) {
      initialStatus = error.status || 0;
      if ([400, 401, 403].includes(initialStatus)) break;
      if (n === 39) throw new Error('Traccar is unavailable after the bounded initialization retry.');
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }

  if (!authenticated) {
    let state;
    try {
      state = await serverInformation();
    } catch {
      throw new Error('Traccar refused existing administrator credentials; preserve users and data.');
    }
    if (state?.newServer !== true) {
      throw new Error('Traccar already initialized with different credentials; no user was modified.');
    }
    // Only the documented first-run state authorizes creating the initial user.
    await request('/api/users', 'POST', { name: 'Connect internal service', email, password });
    cookie = '';
    await request('/api/session', 'POST', { email, password }, true);
  }

  const server = await serverInformation();
  if (server?.newServer === true) {
    throw new Error('Traccar did not complete its initial account registration.');
  }
  if (server?.registration) {
    await request('/api/server', 'PUT', { ...server, registration: false });
  }
  console.log('Traccar interno validado. Administrador autenticado, sem modificar usuários ou credenciais existentes.');
}

main().catch((error) => {
  // No passwords or cookies in logs, but retain the failure category.
  console.error('Traccar bootstrap failed:', error instanceof Error ? error.message : 'unknown error');
  process.exitCode = 1;
});
