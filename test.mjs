import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const dbPath = join(tmpdir(), `meridian-test-${Date.now()}.sqlite`);
const port = 3098;
const passcode = 'test-passphrase-for-ci-only';

const srv = spawn('node', ['local.mjs'], {
  env: {
    ...process.env,
    PORT: String(port),
    DB_PATH: dbPath,
    STAFF_PASSCODE: passcode
  },
  stdio: ['ignore', 'pipe', 'pipe']
});

await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('Server start timeout')), 5000);
  srv.stdout.on('data', d => {
    if (d.toString().includes('running at')) {
      clearTimeout(timer);
      resolve();
    }
  });
  srv.stderr.on('data', d => process.stderr.write(d));
});

const base = `http://127.0.0.1:${port}`;
try {
  // 1. Public & SEO routes
  for (const [p, ct] of [
    ['/', 'text/html'],
    ['/privacy', 'text/html'],
    ['/staff', 'text/html'],
    ['/robots.txt', 'text/plain'],
    ['/sitemap.xml', 'application/xml'],
    ['/favicon.svg', 'image/svg+xml']
  ]) {
    const r = await fetch(base + p);
    assert.equal(r.status, 200, `GET ${p} failed`);
    assert.ok(r.headers.get('content-type').includes(ct), `Content-Type for ${p}`);
  }

  // Verify staff link is unlisted from public homepage footer
  const homeHtml = await (await fetch(base + '/')).text();
  assert.ok(!homeHtml.includes('href="/staff"'), 'Staff dashboard should be unlisted from homepage');

  // 2. Public courses
  const courses = await (await fetch(base + '/api/courses')).json();
  assert.equal(courses.length, 3);

  // 3. Unauthenticated enquiries & header-spoof bypass blocked
  const unauth = await fetch(base + '/api/enquiries');
  assert.equal(unauth.status, 401);

  const spoofed = await fetch(base + '/api/enquiries', {
    headers: { 'oai-authenticated-user-id': 'attacker' }
  });
  assert.equal(spoofed.status, 401, 'Legacy oai-authenticated-user headers must not bypass auth');

  // 4. Auth login + brute-force rate limit check
  const badLogin = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode: 'wrong' })
  });
  assert.equal(badLogin.status, 401);

  const goodLogin = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode })
  });
  assert.equal(goodLogin.status, 200);
  const cookie = goodLogin.headers.get('set-cookie').split(';')[0];
  assert.ok(cookie.startsWith('meridian_staff='));

  // 5. Honeypot & valid enquiry
  const hp = await fetch(base + '/api/enquiries', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Bot User',
      phone: '9810012345',
      program: 'School Foundations',
      website: 'http://spam.example'
    })
  });
  assert.equal(hp.status, 201);

  const validName = 'Verify Student ' + Date.now();
  const validSub = await fetch(base + '/api/enquiries', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: validName,
      phone: '9810012345',
      program: 'School Foundations',
      website: ''
    })
  });
  assert.equal(validSub.status, 201);

  const list = await (await fetch(base + '/api/enquiries', { headers: { Cookie: cookie } })).json();
  assert.ok(!list.some(e => e.name === 'Bot User'), 'Honeypot should not persist');
  const created = list.find(e => e.name === validName);
  assert.ok(created, 'Valid enquiry should persist');

  // 6. PATCH status & notes
  const patchRes = await fetch(base + '/api/enquiries/' + created.id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ status: 'Follow-up Scheduled', notes: 'Call at 5pm' })
  });
  assert.equal(patchRes.status, 200);

  // 7. CSV export
  const csvRes = await fetch(base + '/api/enquiries/export', { headers: { Cookie: cookie } });
  assert.equal(csvRes.status, 200);
  const csvText = await csvRes.text();
  assert.ok(csvText.includes(validName) && csvText.includes('Follow-up Scheduled') && csvText.includes('Call at 5pm'));

  // 8. Course update
  const orig = courses[0];
  const putRes = await fetch(base + '/api/courses/' + orig.id, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ ...orig, fee: '₹2,800 / month' })
  });
  assert.equal(putRes.status, 200);
  const updatedCourses = await (await fetch(base + '/api/courses')).json();
  assert.equal(updatedCourses.find(c => c.id === orig.id).fee, '₹2,800 / month');

  // 9. Logout
  const logoutRes = await fetch(base + '/api/auth/logout', { method: 'POST', headers: { Cookie: cookie } });
  assert.equal(logoutRes.status, 200);

  // 10. Rate limit on /api/auth/login (5 attempts max per window; 2 already used above)
  for (let i = 0; i < 3; i++) {
    await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'wrong' })
    });
  }
  const rateLimited = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode: 'wrong' })
  });
  assert.equal(rateLimited.status, 429, 'Login endpoint should be rate-limited');

  console.log('ALL_TESTS_PASSED');
} finally {
  srv.kill();
  rmSync(dbPath, { force: true });
}
