# Bhavesh RTO & Insurance Advisor CRM — Node Backend

Standalone Node.js rewrite of the Django backend in `../backend`, built with
**Express + TypeScript + Zod + Mongoose (MongoDB Atlas)**. It preserves the
React frontend's API contract: the same paths, request bodies, response
envelopes, session/CSRF behaviour, receipt PDFs, and dashboard payloads.

The original Django backend is untouched. This service can run beside it; point
the frontend at whichever backend you want to use via `VITE_API_URL`.

## Stack

| Concern | Choice |
| --- | --- |
| Runtime / language | Node.js 20+, TypeScript (ESM) |
| HTTP | Express 4 |
| Validation | Zod |
| Database | MongoDB Atlas via Mongoose 8 |
| Auth | Server-side sessions (`express-session` + `connect-mongo`), bcrypt passwords |
| CSRF | Double-submit cookie (`csrftoken` cookie + `X-CSRFToken` header) |
| PDFs | PDFKit (A4 receipts) |
| Email | Nodemailer (SMTP) with console fallback |
| WhatsApp | OpenWA, Meta Cloud API, or console stub |
| Scheduling | `node-cron` daily expiry scan |

## Quick start

### 1. Create a MongoDB Atlas cluster

1. Sign in at <https://cloud.mongodb.com> and create a free cluster.
2. Under **Database Access**, add a database user (username + password).
3. Under **Network Access**, add your current IP (or `0.0.0.0/0` for local
   development only).
4. Click **Connect → Drivers** and copy the `mongodb+srv://…` connection string.
   Add a database name before the `?`, e.g. `…/rto?retryWrites=true&w=majority`.

### 2. Configure environment

```bash
cd node_backend
cp .env.example .env
```

Edit `.env` and set at least:

```dotenv
MONGODB_URI=mongodb+srv://USER:PASSWORD@cluster.mongodb.net/rto?retryWrites=true&w=majority
SECRET_KEY=<long random string>
SESSION_SECRET=<different long random string>
```

Generate secrets with `openssl rand -hex 32`. The server refuses to start in
production with placeholder secrets, and fails fast if `MONGODB_URI` is missing.

### 3. Install and run

```bash
npm install
npm run dev            # tsx watch on http://localhost:5000
```

Production build:

```bash
npm run build
npm start
```

### Run with Docker

Build the production image locally and run it with a production-configured
environment file (never bake secrets into the image):

```bash
docker build -t rto-api .
docker run --rm -p 5000:5000 --env-file .env rto-api
```

The image is built in stages, installs production dependencies only in its
runtime layer, and runs as an unprivileged user. The included health check uses
`/api/health`.

GitHub Actions typechecks and builds on pull requests to `main`. Pushes to
`main` and version tags (`v*`) publish `ghcr.io/<owner>/rto-api` to GitHub
Container Registry. The default branch also receives the `latest` tag; all
images receive a commit SHA tag. Pull requests build the image without
publishing it. Pushes also deploy the SHA-tagged image to a VPS over SSH.

Configure these repository secrets for deployment:

| Secret | Value |
| --- | --- |
| `SERVER_HOST` | VPS hostname or IP |
| `SERVER_USER` | SSH user that can run Docker |
| `SERVER_PORT` | Optional SSH port (defaults to `22`) |
| `SERVER_SSH_KEY` | Private key for that user's SSH access |
| `DEPLOY_PATH` | Optional server directory containing `.env` (defaults to `~/bhavesh-rto-backend`) |
| `GHCR_TOKEN` | Optional Classic PAT (`read:packages`) if the GHCR package is private |
| `GHCR_USERNAME` | Optional GHCR username for `GHCR_TOKEN` (defaults to repository owner) |

Install Docker on the VPS and create the production `.env` file in
`DEPLOY_PATH` before deploying. The container listens on port `5000`; configure
your firewall or reverse proxy accordingly. The workflow falls back to
`GITHUB_TOKEN` (and unauthenticated pull for public packages) when `GHCR_TOKEN`
is unset.

### 4. Create the initial staff admin

The legacy `POST /api/auth/signup` endpoint is public bootstrap and can create
only the first staff admin, regardless of `MAX_ADMIN_ACCOUNTS`. For a fresh
Atlas database without SMTP configured, seed a verified staff admin directly:

```bash
npm run seed:admin -- "Bhavesh Solanki" admin@example.com "your-strong-password"
```

Then log in through the frontend. Login is two-step: email + password issues a
6-digit code (printed to the server console when SMTP is not configured), and
the code creates the session.

### 5. Point the frontend at this backend

`frontend/.env` currently contains:

```dotenv
VITE_API_URL=http://localhost:8004/api
```

Change it to match this server's port, e.g.:

```dotenv
VITE_API_URL=http://localhost:5000/api
```

For local development, leave `CORS_ALLOW_ALL=true` in the backend `.env` (it
reflects the request origin and allows credentials). In production set it to
`false` and set `FRONTEND_ORIGIN` to the SPA's exact origin.

## Environment variables

See `.env.example` for the full list. The important ones:

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port (default `5000`) |
| `MONGODB_URI` | Atlas connection string (required) |
| `MONGODB_DB` | Optional database-name override |
| `SECRET_KEY` | Signs email-verification / password-reset tokens |
| `SESSION_SECRET` | Signs session cookies |
| `FRONTEND_ORIGIN` | Allowed CORS origin and base URL for email links |
| `CORS_ALLOW_ALL` | Reflect any origin (development only) |
| `SEED_ADMIN_PASSWORD` | Required only when `seed:all` must create the verified admin |
| `EMAIL_HOST_USER` / `EMAIL_HOST_PASSWORD` | SMTP credentials; empty = console email |
| `WHATSAPP_PROVIDER` | `auto` (default), `openwa`, `meta`, or `stub` |
| `OPENWA_SERVER_URL` / `OPENWA_SESSION_ID` / `OPENWA_API_KEY` | OpenWA gateway |
| `WHATSAPP_API_TOKEN` / `WHATSAPP_PHONE_NUMBER_ID` | Meta Cloud API |

## API

All routes are mounted under `/api` and use **no trailing slashes**. Every
business response follows `{ success, message?, data?, errors? }`.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/health` | Flat `{ status, timestamp }` health check |
| GET | `/api/auth/admin-exists` | Whether the single admin exists |
| POST | `/api/auth/signup` | Legacy first-staff-admin bootstrap (sends verification email) |
| POST | `/api/auth/register` | Create an account while admin capacity remains |
| POST | `/api/auth/login` | Step 1: credentials → email OTP |
| POST | `/api/auth/login/verify-otp` | Step 2: OTP → session |
| POST | `/api/auth/logout` | Destroy session |
| GET | `/api/auth/me` | Current admin profile |
| POST | `/api/auth/verify-email` | `{ uid, token }` |
| POST | `/api/auth/change-password` | `{ old_password, new_password }` |
| POST | `/api/auth/password-reset/request` | Always returns a generic message |
| POST | `/api/auth/password-reset/confirm` | `{ uid, token, new_password }` |
| GET/POST | `/api/customers` | List (paginated/filterable) / create |
| GET/PUT/PATCH/DELETE | `/api/customers/:id` | Customer CRUD (soft delete on `DELETE`) |
| GET | `/api/customers/trash` | List soft-deleted customers |
| POST | `/api/customers/:id/restore` | Restore soft-deleted customer |
| POST | `/api/customers/:id/recover` | Reconcile retained standalone recovery state |
| DELETE | `/api/customers/:id/permanent` | Permanently delete trashed customer |
| GET | `/api/customers/expiring-soon?days=30` | Expiry window |
| POST | `/api/customers/:id/send-reminder` | WhatsApp reminder + `MessageLog` |
| GET/POST | `/api/payments` | Record a payment (`POST /api/payments`) |
| GET | `/api/receipts` | Overall receipts ledger |
| GET | `/api/receipts/:customerId` | Customer receipt JSON |
| GET | `/api/receipts/:customerId/pdf` | Customer receipt PDF |
| PUT | `/api/receipts/:customerId/amount` | Reconcile total/paid |
| POST | `/api/receipts/:customerId/send-whatsapp` | Send receipt document |
| POST | `/api/receipts/manual` | Save a manual receipt |
| POST | `/api/receipts/manual-pdf` | Save + return a manual receipt PDF |
| PUT | `/api/receipts/manual/:receiptId` | Update a manual receipt |
| GET | `/api/receipts/manual/:receiptId/pdf` | Re-download manual PDF |
| POST | `/api/receipts/manual/:receiptId/send-whatsapp` | Send manual PDF |
| GET/POST | `/api/remarks` | List / create remarks |
| GET/PUT/PATCH/DELETE | `/api/remarks/:id` | Remark CRUD |
| GET | `/api/dashboard/summary` | Customer + manual receipt totals |
| GET | `/api/dashboard/monthly-collection` | `?year=&month=` |
| GET | `/api/dashboard/monthly-customers` | `?year=&month=` |
| GET | `/api/dashboard/broker-summary` | Broker-scoped totals |
| GET | `/api/dashboard/broker-monthly-collection` | Broker-scoped |
| GET | `/api/dashboard/broker-monthly-customers` | Broker-scoped |

### Customer list filters

`category`, `is_broker`, `broker_name`, `rto_name`, `city`,
`application_number`, `search`, `month_from`, `month_to`, `page`, `page_size`
(default 20, max 10000). Category pages use category-specific serializers that
hide unrelated fields, exactly like the Django `CATEGORY_SERIALIZERS`.

## Behaviour notes

- **Session auth, not JWT.** A 30-minute rolling `sessionid` cookie is issued
  after OTP verification. The frontend sends `withCredentials: true`.
- **Cross-site deployments.** In production, the session and CSRF cookies use
  `SameSite=None; Secure`; serve both sites over HTTPS and configure the exact
  `FRONTEND_ORIGIN`. The CSRF token is also exposed in `X-CSRFToken` so a
  separately hosted SPA can echo it without reading the API's cookie.
- **CSRF.** Authenticated unsafe requests must echo the readable `csrftoken`
  cookie in the `X-CSRFToken` header. Anonymous login/signup/password-reset
  calls are exempt, matching DRF's `SessionAuthentication`. The cookie is
  refreshed after login and password changes.
- **Money.** Stored as MongoDB `Decimal128` and serialized as 2-decimal strings
  in customer/payment payloads (dashboard/receipt summaries use numbers where
  Django did). `amount_paid` is always derived from `Payment` rows; it is never
  accepted as customer input.
- **Dates.** Date-only fields (`start_date`, `end_date`, `payment_date`,
  `date_of_work`, manual receipt `date`) are stored at UTC midnight so calendar
  dates never shift. Business "today" uses `Asia/Kolkata`.
- **IDs.** UUID strings are used for `_id` so the frontend sees the same IDs it
  did with Django.
- **Receipt numbers.** `RCPT-000001` / `MNL-000001`, generated through an
  atomic `counters` collection with collision retries.
- **Receipt totals.** Broker customers appear in the overall ledger but are
  excluded from grand totals and the main dashboard, matching Django.
- **Dashboard collection.** Payments are grouped by the customer's
  `start_date` (not `payment_date`); manual receipts are grouped by their own
  `date`.
- **Expiry scan.** `node-cron` runs the scan daily at `07:00 Asia/Kolkata`
  (`0 7 * * *`), flagging customers whose `end_date` is within 30 days and
  clearing everyone else. Run it manually with `npm run scan-expiring -- 30`.
- **WhatsApp.** `WHATSAPP_PROVIDER=auto` uses Meta when its token/phone ID are
  set, otherwise OpenWA when a non-default server URL or API key is configured,
  otherwise the console stub. Receipt sending refuses to run in stub mode.
- **Email.** With empty `EMAIL_HOST_USER` / `EMAIL_HOST_PASSWORD`, verification,
  reset, and OTP emails are printed to the console.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start with `tsx watch` (auto-restart) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run the compiled server |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run scan-expiring -- [days]` | Run the expiry scan once |
| `npm run recover:customer -- <id>` | Reconcile retained recovery state for a customer ID |
| `npm run seed:admin -- "<name>" <email> "<password>"` | Create the verified admin |

`npm run seed:all` can use any database selected by `MONGODB_URI`. If that
database has no admin yet, set `SEED_ADMIN_PASSWORD` to an operator-chosen
password before running it; the seeder does not use a built-in password.

## Data collections

`admins`, `admin_capacity`, `customers`, `payments`, `manual_receipts`,
`remarks`, `message_logs`, `counters`, and `sessions` (managed by
`connect-mongo`). If you restore a backup or manually delete documents from
`admins`, reset or delete the `_id: "admin_accounts"` document in
`admin_capacity` so the capacity counter stays in sync.

## Differences from the Django backend

- No `api_cache`, bloom filters, or in-memory search index — Mongo queries are
  used directly. Behaviour is the same; only the caching layer is gone.
- Passwords are hashed with bcrypt. Existing Django `pbkdf2_sha256` hashes are
  still accepted by the verifier if you import an admin row manually.
- `dashboard/views.py` referenced `Q` without importing it in two helpers; this
  rewrite implements the intended category-matching behaviour.
- The receipt layout is reproduced with PDFKit rather than ReportLab. Field
  names, totals, and A4 styling are preserved; pixel-level output will differ
  slightly.
