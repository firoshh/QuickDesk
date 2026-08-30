# QuickDesk

QuickDesk is an AI-assisted IT service management prototype built for a BSc Software Engineering final project. It supports role-based user and administrator journeys, ticket creation and status tracking, SLA monitoring, notifications, audit records, knowledge-base search, asset visibility, and server-side AI assistance.

## Architecture

- **Frontend:** React 19 and Create React App
- **Backend:** FastAPI with bearer-token authentication
- **Database:** MongoDB Atlas when configured; an explicit demo mode for local presentations
- **AI assistance:** Groq or OpenAI across all five AI modes, live-provider-required UI behavior, deterministic ticket continuity, and explainable historical-resolution matching
- **Testing:** React Testing Library, pytest, and production build verification

The browser never receives the MongoDB URI, JWT signing key, or AI-provider key. Sensitive configuration is read by the backend from environment variables.

## Main capabilities

- User and administrator sign-in flows
- AI-assisted ticket priority and department triage
- Ticket status, SLA, comments, notifications, and audit history
- User dashboard and administrator analytics
- Knowledge-base assistant and IT support response drafting
- Asset inventory and operational reporting views
- Daily, weekly, monthly, yearly, and custom issue reports with a complete printable ticket ledger
- Installable phone PWA for requesters whose computer is unavailable
- Optional shared-secret-authenticated email-to-ticket intake with SMTP status and agent-reply notifications
- Offline demo data for presentations and assessment sessions

## Local setup

### Easiest Windows setup

Open PowerShell in this folder and run:

```powershell
.\Setup-QuickDesk.ps1
```

The setup creates the Python environment, installs all frontend/backend packages, and creates local environment files without overwriting an existing configuration. Then update `quickdesk-backend/.env` and start both services with:

```powershell
.\Start-QuickDesk.ps1
```

The web app opens at `http://localhost:3000`. To recheck the entire project before a demonstration, run:

```powershell
.\Test-QuickDesk.ps1
```

### 1. Frontend

Copy `.env.example` to `.env.local`, then install and start the app:

```powershell
npm install
npm start
```

The frontend is available at `http://localhost:3000`.

After both frontend and backend dependencies are installed, Windows users can start both services with:

```powershell
.\Start-QuickDesk.ps1
```

The launcher checks backend health before opening the React development server and reports whether MongoDB and the selected AI provider are configured or using fallbacks.

### 2. Backend

Create a Python virtual environment, install the backend dependencies, and copy `quickdesk-backend/.env.example` to `quickdesk-backend/.env`. The backend loads this file automatically, then run:

```powershell
cd quickdesk-backend
pip install -r requirements.txt
python main.py
```

The API is available at `http://localhost:8000`; interactive documentation is at `http://localhost:8000/docs`.

If `MONGO_URI` is not set, the API starts in demo mode. Set `AI_PROVIDER=auto`, then configure either `GROQ_API_KEY` (primary) or `OPENAI_API_KEY` (alternative). All five AI modes—triage, department routing, support, knowledge and agent replies—use the selected backend provider. With `AI_REQUIRE_LIVE=true`, AI buttons return a clear setup/provider error instead of presenting local text as generated AI. Ticket submission still uses deterministic continuity rules if the provider is temporarily unavailable, so an outage does not discard a user's support request.

### MongoDB Atlas setup

1. Create an Atlas cluster and a database user with access only to the QuickDesk database.
2. Add the computer or deployed server IP to Atlas Network Access. Avoid `0.0.0.0/0` for a real deployment.
3. Copy the Atlas Python connection string into `quickdesk-backend/.env` as `MONGO_URI`. URL-encode special characters in the username or password.
4. Keep `DB_NAME=quickdesk`. For a fresh development database, set `SEED_DEMO_DATA=true` once to create hashed demo accounts, starter administrator knowledge articles, 60 sanitised IT resolution cases, indexes, and a sample asset. Set it back to `false` after initialisation.
5. Start the backend and open `http://localhost:8000/health`. It should report `"database": "connected"`. The React app synchronises tickets, notifications, users, knowledge, assets, and audit records from the API every 30 seconds and whenever the current page changes.

Never put the Atlas URI in a React environment variable; every `REACT_APP_*` value is visible to browser users.

### Similar resolved incidents

When an administrator opens a ticket, **Resolution intelligence** ranks up to three related cases using issue wording, tags, department and subcategory. It searches the sanitised starter library and real MongoDB tickets whose status is Resolved/Closed and that contain a recorded resolution. Each suggestion shows a similarity percentage, match reason and reusable resolution, with a one-click reply draft. This is explainable case-based retrieval, not a claim that a model was trained on private tickets; every suggestion remains advisory and must be validated for the current device and environment.

You do **not** need to install MongoDB on the laptop when using MongoDB Atlas. Atlas is the hosted database. MongoDB Compass is an optional visual database viewer, not a requirement. Installing MongoDB Community Server is only necessary if you choose to run the database locally instead of using Atlas.

## Phone and PWA access

QuickDesk is responsive and the production build includes a manifest, branded icon, and service worker. Deploy the production build over HTTPS, open the site on the phone, and choose **Install app** (or the browser's **Add to Home Screen** command). Requesters can then sign in, submit a ticket, and follow responses without a laptop. The interface shell can open during a short connection interruption, but live ticket submission still requires network access so the application never pretends that unsent support data reached IT.

## Optional email-to-ticket channel

For organisations that also want a support email address, configure a dedicated mailbox/inbound-email provider to send a JSON webhook to:

```text
POST /api/integrations/email/inbound
X-QuickDesk-Email-Secret: <your long random secret>
```

The relay payload contains `senderEmail`, `senderName`, `subject`, `plainText`, and a unique `messageId`. The complete path is: requester sends mail to the support mailbox → the mailbox provider or relay converts it to JSON → the relay adds the secret header and calls QuickDesk → QuickDesk validates the shared secret and active sender → duplicate message IDs are ignored → the normal AI triage, SLA, sequential `Ticket #` reference, MongoDB record, audit event and in-app notification are created → SMTP sends an acknowledgement when configured. The new item appears in the administrator queue with `source: email`. This header authenticates the relay; it is not a cryptographic signature of each email message. Use HTTPS for deployed intake.

QuickDesk deliberately does not read a personal Gmail or Outlook inbox directly. Connect a dedicated support mailbox through Microsoft 365/Power Automate, Google Apps Script, SendGrid Inbound Parse, Mailgun Routes, or another trusted relay. Set `INBOUND_EMAIL_SECRET` only in the backend and relay environments; never put it in the frontend. The endpoint also rejects malformed addresses, unknown or disabled users, oversized fields, unexpected fields and requests without a valid shared secret.

To send acknowledgement, public agent-reply, and ticket-status emails, set the optional `SMTP_*` variables shown in `quickdesk-backend/.env.example`. If SMTP is unavailable, ticket updates still complete and the failure is logged without exposing credentials. A real deployment should use a verified domain and a provider such as Microsoft 365, Google Workspace with an app-specific credential, SendGrid, or Mailgun.

## Operational PDF reports

Administrators can open **Reports**, select **Today**, **This week**, **This month**, **This year**, or a **Custom range**, and choose **Generate / save PDF**. The printable report includes volume, resolution rate, active SLA breaches, emergency volume, priority and status distributions, and a complete issue ledger with source, requester, ownership, timestamps, description, and SLA outcome. The browser print window creates the PDF, keeping the feature dependency-free and available across modern browsers. The same filtered records can be exported as CSV.

## Docker and CI/CD

Docker is optional; the normal PowerShell launcher still works. To run the full stack in containers, first install Docker Desktop, copy `.env.docker.example` to `.env.docker`, replace the JWT secret and demo passwords, then run:

```powershell
docker compose --env-file .env.docker up --build
```

Open `http://localhost:8080`. The compose stack contains:

- an Nginx-served production React/PWA image;
- a non-root FastAPI backend image with health checks;
- MongoDB with a named persistent volume;
- dependency ordering based on database and API health.

Stop the services without deleting data:

```powershell
docker compose --env-file .env.docker down
```

Do not add `--volumes` unless you intentionally want to erase the container database. For a cloud deployment, use Atlas rather than the bundled MongoDB container and set the backend `MONGO_URI` as a deployment secret.

The GitHub Actions workflow at `.github/workflows/ci-cd.yml` runs the backend tests, frontend tests, and optimised build for pull requests and pushes. After those checks pass on `main` or a version tag, it builds and publishes separate frontend/backend images to GitHub Container Registry. This is continuous delivery to a secured image registry; automatic deployment to a live host requires selecting that host and adding its protected deployment credentials/environment approval.

## Demo accounts

The following credentials are for local demonstration only and can be changed with the backend environment variables shown in `quickdesk-backend/.env.example`:

- Administrator: `admin@quickdesk.io` / `admin123`
- User: `sarah@quickdesk.io` / `user123`

Production builds should set `REACT_APP_ENABLE_DEMO_MODE=false` and use database-backed accounts with password hashes.

## Verification

Run the frontend checks:

```powershell
npm test -- --watchAll=false
npm run build
```

Run the backend checks:

```powershell
cd quickdesk-backend
pytest -q
```

The current regression baseline is **160 automated tests**: 131 backend tests and 29 frontend tests, plus a successful optimised production build. The suite covers authentication, role enforcement, strict validation, MongoDB workflows, protected ticket attachments and asset images, ticket ownership, AI-verified severity, self-help feedback/automatic resolution, status history, public-reply/status notifications, private requester notes, administrator knowledge/asset CRUD, UTC timestamp correctness, SLA and report timing metrics, every Groq/OpenAI assistance mode, live-required and controlled continuity paths, resolution similarity/ranking across 60 curated incident families, email intake security/idempotency/field limits/outbound acknowledgements, password handling, reports/date boundaries and live custom-report state changes, responsive workflows, PWA cache upgrades, theme persistence, and the sign-in/recovery interface.

## Security notes

- Tokens are sent in the `Authorization: Bearer` header, not in URLs.
- Protected endpoints verify the token and recheck the current account and role; administrator endpoints do not trust a client-supplied role.
- Database passwords are upgraded to PBKDF2 hashes when a legacy account signs in.
- CORS origins are configurable and restricted to local development by default.
- AI requests are proxied by the backend so provider credentials do not enter the browser bundle.
- MongoDB indexes are created at startup, and optional development seeding stores password hashes rather than plaintext values.

If a real database password or AI key was ever committed or shared in an earlier copy of this project, revoke and rotate it even after removing it from the current source.

## Current limitations

This is a hardened academic prototype, not a claim of production certification. New ticket attachments and asset images store file content and use protected download routes; old filename-only records cannot recover missing file bytes. Production file handling still needs malware scanning and a scalable storage strategy. Demo-mode data is intentionally not persistent, password-reset delivery is not implemented, PWA installation requires an HTTPS deployment, and email intake/replies require a real mailbox relay plus SMTP configuration. Load testing, independent penetration testing, backup/restore drills, monitoring, privacy approval, and real-user usability evidence remain deployment/assessment activities rather than fabricated claims.

## Repository contents

This repository contains the runnable application, tests, dependency manifests, safe environment examples, startup scripts, and Docker/GitHub Actions configuration. Thesis documents, signed forms, presentation files, evidence screenshots, document-generation helpers, local caches, installed dependencies, and real environment files are intentionally excluded. The application icon in `public/` is retained because the web app and PWA use it.
