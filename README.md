# Tadhkira

A ticketing system for IT and customer support teams, in English and Arabic. Tadhkira (تذكرة) means "ticket". Change the name with `APP_NAME` in `.env`.

One installation serves many companies. Each company sees only its own people, projects and tickets.

## Run it on your computer with Docker

1. Install [Docker Desktop](https://www.docker.com) and start it.
2. **Windows:** double-click `start-docker-windows.bat`. **Mac or Linux:** run `./start-docker.sh`.
3. Open http://localhost:3000 and create the platform admin account.

The first start downloads and builds everything, so it takes longer than later ones. It also writes `.env` with random passwords. Keep that file: the database password in it cannot be recovered.

| Container | Job |
| --- | --- |
| `web` | Screens and API |
| `worker` | Email in and out, webhooks, clean-up |
| `db` | PostgreSQL |
| `caddy` | HTTPS, on a server only |

Useful commands: `docker compose logs -f web`, `docker compose down` (stop, keeps data), `docker compose up -d --build` (update after changing code). **`docker compose down -v` deletes all data.**

Without Docker: install Node.js 22.18 or newer and use `start-windows.bat`, or `npm ci && npm run build && npm start`. That uses a small built-in database in the `data` folder, for trying things out.

## What it does

- Board with drag and drop, list with filters and full-text search, reports
- Tickets with type, priority, assignee, labels, due date, files, comments, internal notes and a full history
- Four roles:
  - **Platform admin** (you): adds companies, switches them off and on, sees all logs, and can open any company to manage its people and tickets. The company sees each visit in its own log.
  - **Admin**: manages one company's people, projects, tickets, webhooks and logs
  - **Agent**: works on all tickets in the company
  - **Requester**: sees only their own tickets, in projects marked "Open to requesters"
- Email out (assignments, replies, invitations, password links) and email in (messages become tickets, replies become comments)
- Signed webhooks and an API for connecting other systems

Keys: `C` creates a ticket, `/` searches, `Shift` + left or right arrow moves the focused card.

## Connect email

Copy `.env.example` to `.env`, fill in the SMTP and IMAP lines, and restart. Test it in Admin > Email.

- Use a mailbox made only for the system. Every unread message in it is read.
- One mailbox serves all companies. A sender with an account goes to their own company.
- With `IMAP_ACCEPT_UNKNOWN=true`, people without an account can write to `support+SHORTNAME@yourdomain`, using the short name from the Companies page. Your mail provider must support `+` addresses.
- An email address can belong to one company only.
- A reply becomes a comment only if it answers an email this system sent and comes from the person it was sent to.
- Providers that no longer accept passwords for IMAP or SMTP need an app password. OAuth sign-in to mailboxes is not built yet.

## Connect other systems

**API.** Create a token under your account, then:

    curl http://localhost:3000/api/issues -H "Authorization: Bearer TOKEN"
    curl http://localhost:3000/api/issues -H "Authorization: Bearer TOKEN" -H "Content-Type: application/json" \
      -d '{"projectId":"ID","title":"Created by a script"}'

`GET /api/bootstrap` lists projects and people with their ids. All routes are in `server/app.ts`.

**Webhooks.** Add an address in Admin > Webhooks. Events: `issue.created`, `issue.updated`, `issue.commented`, `issue.deleted`. Check that `X-Signature-256` equals `sha256=` plus the HMAC-SHA256 of the raw body, using the secret you were shown.

## Put it on a server

You need a Linux server with Docker (any provider, or your own), ports 80 and 443 open, and a domain name that points to it.

1. Copy this folder to the server and run `./start-docker.sh tickets.example.com` with your domain. HTTPS certificates are automatic.
2. Open the site and create the platform admin account with the `SETUP_TOKEN` from `.env`.
3. Add your companies. Each first admin gets a link to choose a password.
4. Schedule `scripts/backup.sh` every day, copy the backups and `.env` to another machine, and practise a restore.

To restore on a new server, start the system once first, then run the restore command at the end of `scripts/backup.sh`.

To use a managed PostgreSQL, set `DATABASE_URL` for `web` and `worker` in `docker-compose.yml` and remove `db`. The database user must be allowed to create a role.

**Locked out, or need another platform admin?**

    docker compose exec web node server/platform-admin.ts you@example.com "Your Name"

**Upgrading the first version of this app?** Your data is kept and becomes a company called "Main". Its admins stay admins of that company. Create a platform admin with `node server/platform-admin.ts`, while the app is stopped. Data does not move by itself from the built-in database to PostgreSQL.

## Logs

- **In the app:** Admin > Logs for one company, Logs for the whole platform. They record sign-ins, failed tries, lockouts, password changes, platform admin visits, and changes to people, projects, webhooks, API tokens and companies, with the time, person and IP address. Nobody can edit them in the app. They are kept for `LOG_DAYS` (365).
- **On each ticket:** the History tab shows every change to it.
- **Technical logs:** `docker compose logs web` shows each request and error. Docker keeps up to 200 MB per container.

On your own computer Docker hides real addresses, so every IP address in the logs looks the same. On a server they are correct.

## Before you go live

- [ ] PostgreSQL, HTTPS and daily backups are running, and you have restored one
- [ ] SPF, DKIM and DMARC are set for the sending domain
- [ ] `npm audit` is clean and someone is responsible for updates
- [ ] The platform admin account has a strong, unique password: it can open every company
- [ ] An independent security test has been done
- [ ] A lawyer has checked your duties under Oman's Personal Data Protection Law (Royal Decree 6/2022, amended by 68/2026): privacy notice, consent, retention, and where data and email are hosted

## Develop it

    npm run dev:server     # API on port 3000, restarts when you save
    npm run dev:web        # screens on port 5173, updates when you save
    npm run typecheck
    npm test               # add TEST_DATABASE_URL=postgres://... to test on PostgreSQL (wipes that database)

| Folder | What is in it |
| --- | --- |
| `shared/` | Statuses, priorities, types and roles used by both sides |
| `server/app.ts` | Routes, sign-in, permissions |
| `server/issues.ts` | Ticket rules and database queries |
| `server/db.ts` | Database access. Use `db.org(id)` for anything done for a company |
| `server/jobs.ts`, `inbound.ts`, `notify.ts` | Email and webhooks |
| `server/migrations/` | Database changes. Add a new numbered file; never edit an old one |
| `web/src/` | Screens. Texts are in `i18n.ts`, colours at the top of `styles.css` |

## Security in brief

Passwords are hashed with scrypt. Sessions, links and API tokens are stored only as hashes. Cookies are HttpOnly, SameSite and, on HTTPS, Secure. Changes need a header that other websites cannot send. A strict content security policy is set, all queries are parameterised, sign-in is rate limited with a lockout, uploads are always served as downloads, and webhooks cannot reach private addresses. Sign-ins and admin actions are written to the `audit_log` table.

Companies are kept apart twice. The app filters by company, and PostgreSQL row-level security refuses other companies' rows even if a query forgets to. When you add a table with company data, give it `org_id` and a policy as in `002_companies.sql`; a test fails if you add `org_id` without one.

Known limits: no two-factor sign-in or single sign-on yet, uploads are not virus-scanned, rate limits are counted per app process, agents can see every project in their company, and there is no billing or self sign-up.
