import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import worker from './dist/server/index.js';

const port = Number(process.env.PORT || 3000);
const origin = `http://127.0.0.1:${port}`;
const database = new DatabaseSync(process.env.DB_PATH || 'meridian-local.sqlite');

database.exec('BEGIN');
try {
  const existingEnquiries = database.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'enquiries'"
  ).get();

  if (!existingEnquiries) {
    database.exec(readFileSync(new URL('./drizzle/0000_enquiries.sql', import.meta.url), 'utf8'));
  } else if (!existingEnquiries.sql.includes('Follow-up Scheduled')) {
    database.exec(`
      CREATE TABLE enquiries_v2 (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        program TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'New' CHECK (status IN ('New', 'Contacted', 'Follow-up Scheduled', 'Enrolled', 'Not Interested')),
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT ''
      );
      INSERT INTO enquiries_v2 (id, name, phone, program, status, created_at)
      SELECT id, name, phone, program, status, created_at FROM enquiries;
      DROP TABLE enquiries;
      ALTER TABLE enquiries_v2 RENAME TO enquiries;
    `);
  }

  database.exec(readFileSync(new URL('./drizzle/0001_production_fields.sql', import.meta.url), 'utf8'));
  database.exec('COMMIT');
} catch (error) {
  database.exec('ROLLBACK');
  throw error;
}

const DB = {
  prepare(sql) {
    const statement = database.prepare(sql);
    const withParameters = parameters => ({
      run: () => ({ meta: statement.run(...parameters) }),
      all: () => ({ results: statement.all(...parameters) }),
      first: () => statement.get(...parameters) ?? null
    });
    return { ...withParameters([]), bind: (...parameters) => withParameters(parameters) };
  }
};

const env = {
  DB,
  STAFF_PASSCODE: process.env.STAFF_PASSCODE || randomBytes(9).toString('base64url'),
  AUTH_SECRET: process.env.AUTH_SECRET || randomBytes(32).toString('hex'),
  RESEND_API_KEY: process.env.RESEND_API_KEY || '',
  NOTIFY_EMAIL: process.env.NOTIFY_EMAIL || '',
  WEBHOOK_URL: process.env.WEBHOOK_URL || '',
  TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY || ''
};

const ctx = {
  waitUntil(promise) {
    Promise.resolve(promise).catch(error => console.error('Background task error:', error));
  }
};

createServer(async (incoming, outgoing) => {
  try {
    if (incoming.headers.host !== new URL(origin).host) {
      outgoing.writeHead(403).end();
      return;
    }
    const headers = new Headers(incoming.headers);
    const method = incoming.method;
    const body = ['GET', 'HEAD'].includes(method) ? undefined : Readable.toWeb(incoming);
    const url = new URL(incoming.url, origin);
    if (url.origin !== origin) {
      outgoing.writeHead(403).end();
      return;
    }
    const response = await worker.fetch(new Request(url, { method, headers, body, duplex: 'half' }), env, ctx);
    const outHeaders = Object.fromEntries(response.headers);
    outgoing.writeHead(response.status, outHeaders);
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error(error);
    outgoing.writeHead(500).end('Local preview error');
  }
}).listen(port, '127.0.0.1', () => {
  console.log('Meridian Study Co. running at ' + origin);
  console.log('Staff passcode: ' + env.STAFF_PASSCODE);
});
