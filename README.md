# Meridian Study Co.

Coaching centre website template with a public enquiry form, spam protection, lead notifications, and a staff CRM dashboard (`/staff`).

## Live Demo

- **Public Website:** https://meridian-study-co.umangjain1708.workers.dev/
- **Staff CRM Dashboard:** https://meridian-study-co.umangjain1708.workers.dev/staff *(passcode-protected)*

## Features

- **Public website (`/`)**: Responsive landing page with live-editable batches/fees, FAQ accordion, Sector 62 Noida map embed, Open Graph tags, canonical URL, JSON-LD `EducationalOrganization` schema, and `/privacy`.
- **SEO**: `/robots.txt`, `/sitemap.xml`, and `/favicon.svg`.
- **Spam & brute-force protection**: Honeypot field, IP-based rate limiting on both `/api/enquiries` and `/api/auth/login`, and optional Cloudflare Turnstile verification.
- **Staff CRM (`/staff`)**: Unlisted, passcode-authenticated dashboard (HMAC-SHA256 `HttpOnly` cookie) with search, status filtering, follow-up notes, one-click `tel:` / WhatsApp links, CSV export, and a live Batches & Fees editor.
- **Lead notifications**: Optional email alerts (Resend, formatted in IST) and webhook alerts on new enquiries.

## Run locally

Requires Node.js 24 or newer:

```bash
npm run dev
```

Open `http://127.0.0.1:3000` for the public site, and `http://127.0.0.1:3000/staff` for the staff dashboard. A random local passcode is generated and printed in the terminal on startup (or set `STAFF_PASSCODE=...` in your environment).

Run the automated test suite:

```bash
npm test
```

## Deploy to Cloudflare Workers + D1

1. Create a D1 database and update `database_id` in `wrangler.toml`:
   ```bash
   wrangler d1 create meridian-db
   ```
2. Apply schema and seed batches:
   ```bash
   wrangler d1 execute meridian-db --remote --file=drizzle/0000_enquiries.sql
   wrangler d1 execute meridian-db --remote --file=drizzle/0001_production_fields.sql
   ```
3. Set required secrets (use a long passphrase for `STAFF_PASSCODE` and a 32+ char random string for `AUTH_SECRET`):
   ```bash
   wrangler secret put STAFF_PASSCODE
   wrangler secret put AUTH_SECRET
   ```
4. Build and deploy:
   ```bash
   npm run deploy
   ```

## Pre-Launch Client Checklist

Before handing this site over to a live client, replace all sample content:

1. **Content & Claims**: Remove `.demo-banner` from `public/index.html` and replace placeholder stats (`94%`, `15 max`), testimonials, faculty bio, phone number (`+91 98100 00000`), address, and `public/classroom.webp` with the client's verified data and real photos.
2. **Domain & SEO**: Update `https://meridianstudy.in` in `public/index.html` (`canonical`, `og:image`), `public/robots.txt`, and `public/sitemap.xml` to the client's domain.
3. **Privacy Policy**: Update `[Client Contact Name]` and email in `public/privacy.html` and have the client review it.
4. **Analytics**: Uncomment the Cloudflare Web Analytics snippet in `public/index.html` with the client's beacon token.
5. **Backups**: Schedule regular D1 exports:
   ```bash
   wrangler d1 export meridian-db --remote --output=meridian-backup-$(date +%F).sql
   ```
6. **Quality Check**: Run a Lighthouse audit (Performance, Accessibility, Best Practices, SEO) in Chrome DevTools against the deployed URL before final handover.
