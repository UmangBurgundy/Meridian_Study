const allowedStatuses = new Set([
  'New',
  'Contacted',
  'Follow-up Scheduled',
  'Enrolled',
  'Not Interested'
]);

const defaultBatches = new Set([
  'School Foundations',
  'CBSE Board Prep',
  'JEE & NEET Prep'
]);

const SESSION_COOKIE = 'meridian_staff';
const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours
const RATE_LIMIT_WINDOW_MS = 1000 * 60 * 10; // 10 minutes
const RATE_LIMIT_MAX = 5;

const securityHeaders = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src https://www.google.com https://challenges.cloudflare.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin'
};

function json(value, status = 200, extraHeaders = {}) {
  return Response.json(value, {
    status,
    headers: { ...securityHeaders, ...extraHeaders }
  });
}

function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  if (aBytes.length !== bBytes.length) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

async function signValue(payload, secret) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  const hex = Array.from(new Uint8Array(sig), b => b.toString(16).padStart(2, '0')).join('');
  return `${payload}.${hex}`;
}

async function verifySessionCookie(request, env) {
  const secret = env.AUTH_SECRET;
  if (!secret || !env.STAFF_PASSCODE) return false;
  const cookieHeader = request.headers.get('Cookie') || '';
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  if (!match) return false;

  const token = decodeURIComponent(match[1]);
  const lastDot = token.lastIndexOf('.');
  if (lastDot <= 0) return false;

  const payload = token.slice(0, lastDot);
  const expected = await signValue(payload, secret);
  if (!timingSafeEqual(token, expected)) return false;

  const expiresAt = Number(payload);
  return Number.isFinite(expiresAt) && expiresAt > Date.now();
}

async function isAuthenticated(request, env) {
  return verifySessionCookie(request, env);
}

async function readJsonBody(request, maxBytes = 4096) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
    return { error: 'Send the request as JSON.', status: 415 };
  }
  const reader = request.body?.getReader();
  if (!reader) return { error: 'Missing request body.', status: 400 };
  const decoder = new TextDecoder();
  let payload = '';
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return { error: 'Request payload is too large.', status: 413 };
    }
    payload += decoder.decode(value, { stream: true });
  }
  payload += decoder.decode();
  try {
    return { data: JSON.parse(payload) };
  } catch {
    return { error: 'Invalid JSON payload.', status: 400 };
  }
}

async function checkRateLimit(db, key) {
  const now = Date.now();
  const row = await db.prepare('SELECT count, window_start FROM rate_limits WHERE key = ?').bind(key).first();
  if (!row || now - row.window_start > RATE_LIMIT_WINDOW_MS) {
    await db
      .prepare('INSERT OR REPLACE INTO rate_limits (key, count, window_start) VALUES (?, 1, ?)')
      .bind(key, now)
      .run();
    return true;
  }
  if (row.count >= RATE_LIMIT_MAX) {
    return false;
  }
  await db.prepare('UPDATE rate_limits SET count = count + 1 WHERE key = ?').bind(key).run();
  return true;
}

async function verifyTurnstile(token, secret, ip) {
  if (!secret) return true;
  if (typeof token !== 'string' || !token.trim()) return false;
  const body = new URLSearchParams({ secret, response: token.trim() });
  if (ip) body.set('remoteip', ip);
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body
  });
  const outcome = await res.json().catch(() => ({}));
  return Boolean(outcome.success);
}

function getClientIp(request) {
  return request.headers.get('CF-Connecting-IP') || 'local';
}

function formatIst(isoString) {
  return new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata'
  }).format(new Date(isoString));
}

async function notifyNewEnquiry(env, enquiry) {
  const tasks = [];
  if (env.WEBHOOK_URL) {
    tasks.push(
      fetch(env.WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'enquiry.created',
          enquiry
        })
      })
    );
  }
  if (env.RESEND_API_KEY && env.NOTIFY_EMAIL) {
    tasks.push(
      fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: env.NOTIFY_FROM || 'Meridian Study Co. <onboarding@resend.dev>',
          to: [env.NOTIFY_EMAIL],
          subject: `New Class Enquiry: ${enquiry.name} (${enquiry.program})`,
          text: [
            'A new trial class enquiry was submitted:',
            '',
            `Name: ${enquiry.name}`,
            `Phone: ${enquiry.phone}`,
            `Batch: ${enquiry.program}`,
            `Time (IST): ${formatIst(enquiry.created_at)}`
          ].join('\n')
        })
      })
    );
  }
  await Promise.allSettled(tasks);
}

function escapeCsvCell(value) {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

async function submitEnquiry(request, env, ctx) {
  const parsed = await readJsonBody(request, 4096);
  if (parsed.error) return json({ error: parsed.error }, parsed.status);

  const { name, phone, program, website, turnstileToken } = parsed.data ?? {};

  // Honeypot trap: bots often fill hidden fields named "website".
  if (typeof website === 'string' && website.trim().length > 0) {
    return json({ saved: true }, 201);
  }

  const clientIp = getClientIp(request);

  const allowed = await checkRateLimit(env.DB, `enquiry:${clientIp}`);
  if (!allowed) {
    return json({ error: 'Too many requests. Please wait a few minutes and try again.' }, 429);
  }

  const turnstileOk = await verifyTurnstile(turnstileToken, env.TURNSTILE_SECRET_KEY, clientIp);
  if (!turnstileOk) {
    return json({ error: 'Please complete the verification check and try again.' }, 400);
  }

  const { results: courseRows } = await env.DB.prepare('SELECT name FROM courses').all();
  const validBatches = courseRows.length > 0 ? new Set(courseRows.map(r => r.name)) : defaultBatches;

  if (
    typeof name !== 'string' ||
    name.trim().length < 2 ||
    name.trim().length > 80 ||
    typeof phone !== 'string' ||
    !/^\+?[0-9][0-9 ()-]{8,17}$/.test(phone.trim()) ||
    phone.replace(/\D/g, '').length < 10 ||
    phone.replace(/\D/g, '').length > 15 ||
    !validBatches.has(program)
  ) {
    return json({ error: 'Enter a name, a phone number with 10–15 digits, and a listed batch.' }, 400);
  }

  const enquiry = {
    id: crypto.randomUUID(),
    name: name.trim(),
    phone: phone.trim(),
    program,
    status: 'New',
    notes: '',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  await env.DB.prepare(
    'INSERT INTO enquiries (id, name, phone, program, status, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  )
    .bind(
      enquiry.id,
      enquiry.name,
      enquiry.phone,
      enquiry.program,
      enquiry.status,
      enquiry.notes,
      enquiry.created_at,
      enquiry.updated_at
    )
    .run();

  if (ctx?.waitUntil) {
    ctx.waitUntil(notifyNewEnquiry(env, enquiry));
  }

  return json({ saved: true }, 201);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    try {
      // Origin check for all mutating API calls
      if (path.startsWith('/api/') && method !== 'GET' && method !== 'HEAD') {
        const originHeader = request.headers.get('Origin');
        if (originHeader && originHeader !== url.origin) {
          return json({ error: 'Request origin is invalid.' }, 403);
        }
      }

      // Auth endpoints
      if (path === '/api/auth/me' && method === 'GET') {
        const authenticated = await isAuthenticated(request, env);
        return json({ authenticated });
      }

      if (path === '/api/auth/login' && method === 'POST') {
        const clientIp = getClientIp(request);
        const allowed = await checkRateLimit(env.DB, `login:${clientIp}`);
        if (!allowed) {
          return json({ error: 'Too many login attempts. Please wait a few minutes and try again.' }, 429);
        }

        const parsed = await readJsonBody(request, 1024);
        if (parsed.error) return json({ error: parsed.error }, parsed.status);

        const expectedPasscode = env.STAFF_PASSCODE;
        const secret = env.AUTH_SECRET;
        if (!expectedPasscode || !secret) {
          return json({ error: 'Staff authentication is not configured on the server.' }, 500);
        }
        const provided = parsed.data?.passcode;
        if (typeof provided !== 'string' || !timingSafeEqual(provided, expectedPasscode)) {
          return json({ error: 'Incorrect staff passcode.' }, 401);
        }

        const expiresAt = Date.now() + SESSION_TTL_MS;
        const signed = await signValue(String(expiresAt), secret);
        const secureFlag = url.protocol === 'https:' ? '; Secure' : '';
        return json(
          { authenticated: true },
          200,
          {
            'Set-Cookie': `${SESSION_COOKIE}=${encodeURIComponent(signed)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}${secureFlag}`
          }
        );
      }

      if (path === '/api/auth/logout' && method === 'POST') {
        return json(
          { authenticated: false },
          200,
          {
            'Set-Cookie': `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
          }
        );
      }

      // Public courses endpoint
      if (path === '/api/courses' && method === 'GET') {
        const { results } = await env.DB.prepare(
          'SELECT id, tag, name, description, schedule, fee, sort_order FROM courses ORDER BY sort_order ASC'
        ).all();
        return json(results);
      }

      // Public enquiry submission
      if (path === '/api/enquiries' && method === 'POST') {
        return await submitEnquiry(request, env, ctx);
      }

      // Protected staff API routes
      if (path.startsWith('/api/enquiries') || path.startsWith('/api/courses/')) {
        const canManage = await isAuthenticated(request, env);
        if (!canManage) {
          return json({ error: 'Staff sign-in required.' }, 401);
        }

        if (path === '/api/enquiries' && method === 'GET') {
          const statusFilter = url.searchParams.get('status') || '';
          const search = (url.searchParams.get('q') || '').trim().toLowerCase();
          const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 100), 1), 500);
          const offset = Math.max(Number(url.searchParams.get('offset') || 0), 0);

          const conditions = [];
          const params = [];
          if (statusFilter && statusFilter !== 'All' && allowedStatuses.has(statusFilter)) {
            conditions.push('status = ?');
            params.push(statusFilter);
          }
          if (search) {
            conditions.push('(LOWER(name) LIKE ? OR LOWER(phone) LIKE ? OR LOWER(notes) LIKE ?)');
            const pattern = `%${search}%`;
            params.push(pattern, pattern, pattern);
          }

          const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
          const sql = `SELECT id, name, phone, program, status, notes, created_at, updated_at FROM enquiries ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`;
          const { results } = await env.DB.prepare(sql).bind(...params, limit, offset).all();
          return json(results);
        }

        if (path === '/api/enquiries/export' && method === 'GET') {
          const { results } = await env.DB.prepare(
            'SELECT name, phone, program, status, notes, created_at, updated_at FROM enquiries ORDER BY created_at DESC LIMIT 2000'
          ).all();
          const header = ['Name', 'Phone', 'Batch', 'Status', 'Notes', 'Created At', 'Updated At'].join(',');
          const rows = results.map(r =>
            [r.name, r.phone, r.program, r.status, r.notes, r.created_at, r.updated_at]
              .map(escapeCsvCell)
              .join(',')
          );
          const csv = [header, ...rows].join('\r\n');
          return new Response(csv, {
            headers: {
              ...securityHeaders,
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition': 'attachment; filename="meridian-enquiries.csv"'
            }
          });
        }

        const enquiryId = path.match(/^\/api\/enquiries\/([0-9a-f-]{36})$/)?.[1];
        if (enquiryId && method === 'PATCH') {
          const parsed = await readJsonBody(request, 2048);
          if (parsed.error) return json({ error: parsed.error }, parsed.status);

          const updates = [];
          const params = [];
          if (parsed.data?.status !== undefined) {
            if (!allowedStatuses.has(parsed.data.status)) {
              return json({ error: 'Invalid status value.' }, 400);
            }
            updates.push('status = ?');
            params.push(parsed.data.status);
          }
          if (parsed.data?.notes !== undefined) {
            if (typeof parsed.data.notes !== 'string' || parsed.data.notes.length > 500) {
              return json({ error: 'Notes must be 500 characters or fewer.' }, 400);
            }
            updates.push('notes = ?');
            params.push(parsed.data.notes.trim());
          }
          if (updates.length === 0) {
            return json({ error: 'Nothing to update.' }, 400);
          }

          const updatedAt = new Date().toISOString();
          updates.push('updated_at = ?');
          params.push(updatedAt, enquiryId);

          const result = await env.DB.prepare(`UPDATE enquiries SET ${updates.join(', ')} WHERE id = ?`)
            .bind(...params)
            .run();
          return result.meta.changes
            ? json({ saved: true, updated_at: updatedAt })
            : json({ error: 'Enquiry not found.' }, 404);
        }

        const courseId = path.match(/^\/api\/courses\/([a-z0-9-]+)$/)?.[1];
        if (courseId && method === 'PUT') {
          const parsed = await readJsonBody(request, 2048);
          if (parsed.error) return json({ error: parsed.error }, parsed.status);

          const { tag, name, description, schedule, fee } = parsed.data ?? {};
          if (
            typeof tag !== 'string' || !tag.trim() ||
            typeof name !== 'string' || !name.trim() ||
            typeof description !== 'string' || !description.trim() ||
            typeof schedule !== 'string' || !schedule.trim() ||
            typeof fee !== 'string' || !fee.trim()
          ) {
            return json({ error: 'All course fields are required.' }, 400);
          }

          const result = await env.DB.prepare(
            'UPDATE courses SET tag = ?, name = ?, description = ?, schedule = ?, fee = ? WHERE id = ?'
          )
            .bind(tag.trim(), name.trim(), description.trim(), schedule.trim(), fee.trim(), courseId)
            .run();
          return result.meta.changes
            ? json({ saved: true })
            : json({ error: 'Course not found.' }, 404);
        }

        return json({ error: 'Route not found.' }, 404);
      }

      // Static assets
      const asset = Object.hasOwn(assets, path) ? assets[path] : undefined;
      if (!asset || !['GET', 'HEAD'].includes(method)) {
        return json({ error: 'Page not found.' }, 404);
      }
      const [type, content] = asset;
      const body =
        type === 'image/webp'
          ? Uint8Array.from(atob(content), character => character.charCodeAt(0))
          : content;
      return new Response(method === 'HEAD' ? null : body, {
        headers: { ...securityHeaders, 'Content-Type': type }
      });
    } catch (error) {
      console.error('Worker error:', error);
      return json({ error: 'The site could not complete the request. Please try again.' }, 500);
    }
  }
};
