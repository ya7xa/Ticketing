# Tadhkira

A ticketing system for IT and customer support teams, in English and Arabic. Tadhkira (تذكرة) means "ticket". Change the name with `APP_NAME` in `.env`.

Made for one organisation: a company, a university, a department. People see only the projects and tickets they have been added to.

## Run it on your computer with Docker

1. Install [Docker Desktop](https://www.docker.com) and start it.
2. **Windows:** double-click `start-docker-windows.bat`. **Mac or Linux:** run `./start-docker.sh`.
3. Open http://localhost:3000 and create the admin account. Until you connect a mail server, open the test mailbox at http://localhost:8025 to read the emailed codes.

The first start downloads and builds everything, so it takes longer than later ones. It also writes `.env` with random passwords. Keep that file: the database password in it cannot be recovered.

| Container | Job |
| --- | --- |
| `web` | Screens and API |
| `worker` | Email in and out, webhooks, clean-up |
| `db` | PostgreSQL |
| `files` | Uploaded files, in S3-style storage (VersityGW) that only the app can reach |
| `mailbox` | Test mailbox at http://localhost:8025. Not used on a server |
| `caddy` | HTTPS, on a server only |

Useful commands: `docker compose logs -f web`, `docker compose down` (stop, keeps data), `docker compose up -d --build` (update after changing code). **`docker compose down -v` deletes all data.**

Without Docker: install Node.js 22.18 or newer and use `start-windows.bat`, or `npm ci && npm run build && npm start`. That uses a small built-in database in the `data` folder, for trying things out.

## What it does

- **Projects for any kind of work**: a simple board, or a backlog with sprints when the owner switches it on
- **Tickets** with a checklist, files and pictures, due date, effort, labels, @mentions, internal notes and full history
- **Overview** for project owners: progress, sprints, overdue work, workload by person and latest activity across their projects
- **Notifications** in the app and by email when you are assigned, mentioned, added or answered
- English and Arabic, webhooks and an API

| Who | Sees | Can |
| --- | --- | --- |
| Admin | Everything | Add and delete people, create projects, change settings, read the logs |
| Project owner | Their projects | Choose the team, run sprints, delete tickets, see the overview |
| Project member | Their projects | Create and change tickets, comment, attach files |
| Someone added to one ticket | Only that ticket | Work on it |
| Requester (such as a customer) | Only their own tickets | Send tickets to projects marked "Open to requesters", and reply |

Admins can open every project, so give that role to very few people. To mention someone, type `@` and choose a name. Only people who can open the ticket can be mentioned.

Keys: `C` creates a ticket, `/` searches, `Shift` + left or right arrow moves the focused card, `Ctrl` + `Enter` posts a comment.

## Signing in

Everyone signs in with a password and a 6-digit code sent to their email, so every account has a working address. A code works once, for 10 minutes. Invitations and password links go only to the person's own inbox: admins never see them.

Admins can limit staff to your own email domain in Admin > Organisation, and can let people with that domain register themselves. New people see no project until an owner adds them.

## Connect email

Fill in the SMTP lines in `.env` (and IMAP, to turn emails into tickets), then run `docker compose up -d`. Test it in Admin > Email.

- By default emails say who did what and link to the ticket, without its title or text. Change this in Admin > Organisation.
- Use a mailbox made only for the system. Every unread message in it is read.
- With `IMAP_ACCEPT_UNKNOWN=true`, people without an account can open tickets by writing to `support+SHORTNAME@yourdomain`, where SHORTNAME is your organisation's name in small letters with dashes. Your mail provider must support `+` addresses.
- A reply becomes a comment only if it answers an email this system sent and comes from the person it was sent to.
- Providers that no longer accept passwords for IMAP or SMTP need an app password. OAuth sign-in to mailboxes is not built yet.

## Connect other systems

**API.** Create a token under your account, then:

    curl http://localhost:3000/api/issues -H "Authorization: Bearer TOKEN"
    curl http://localhost:3000/api/issues -H "Authorization: Bearer TOKEN" -H "Content-Type: application/json" \
      -d '{"projectId":"ID","title":"Created by a script"}'

`GET /api/bootstrap` lists projects and people with their ids. All routes are in `server/app.ts`.

**Webhooks.** Add an address in Admin > Webhooks. Events: `issue.created`, `issue.updated`, `issue.commented`, `issue.deleted`. Check that `X-Signature-256` equals `sha256=` plus the HMAC-SHA256 of the raw body, using the secret you were shown.

## Uploaded files

Files are encrypted by the app (AES-256) before they are stored, so the storage never holds a readable copy. The key is made on first use and kept in the `uploads` volume, apart from the files. **Without the key the files cannot be recovered**; `scripts/backup.sh` saves both.

To use AWS S3 instead of the local storage, fill in the `S3_` lines in `.env` with a private bucket. Do this before you upload anything: files do not move by themselves.

## Put it on a server

You need a Linux server with Docker, ports 80 and 443 open, a domain name that points to it, and a mail server.

1. Copy this folder to the server and run `./start-docker.sh tickets.example.com` with your domain. It writes `.env` and asks for your SMTP settings. Fill them in and run it again. HTTPS certificates are automatic.
2. Open the site and create the admin account with the `SETUP_TOKEN` from `.env`.
3. Invite people in Admin > People, then add them to projects.
4. Schedule `scripts/backup.sh` every day, copy the backups and `.env` to another machine, and practise a restore. The commands are at the end of that file.

**Admin locked out, or their email stopped working?** This prints a link. The second form also changes the address.

    docker compose exec web node server/admin-link.ts you@example.com
    docker compose exec web node server/admin-link.ts old@example.com new@example.com

**Upgrading?** Run `docker compose up -d --build`. Data is kept. After the update to teams, everyone signs in again with an emailed code, the platform admin becomes the organisation's admin, and people who could see a project stay in its team until an owner removes them. Installed for several companies? Set `COMPANIES=many` in `.env` before you upgrade.

## Logs

- **In the app:** Admin > Logs. They record sign-ins, wrong passwords and codes, lockouts, password changes, and changes to people, project teams, ticket access, settings, webhooks and API tokens, with the time, person and IP address. Nobody can edit them in the app. They are kept for `LOG_DAYS` (365).
- **On each ticket:** the History tab shows every change to it.
- **Technical logs:** `docker compose logs web` shows each request and error. Docker keeps up to 200 MB per container.

On your own computer Docker hides real addresses, so every IP address in the logs looks the same. On a server they are correct.

## Before you go live

- [ ] PostgreSQL, HTTPS and daily backups are running, and you have restored one
- [ ] SPF, DKIM and DMARC are set for the sending domain
- [ ] `npm audit` is clean and someone is responsible for updates
- [ ] Few people are admins, and each has a strong password on this system and on their email account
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
| `server/accounts.ts`, `files.ts` | Sign-in codes and deleting people; encrypted file storage |
| `server/db.ts` | Database access. Use `db.as(person)` for anything done for a person |
| `server/jobs.ts`, `inbound.ts`, `notify.ts` | Email and webhooks |
| `server/migrations/` | Database changes. Add a new numbered file; never edit an old one |
| `web/src/` | Screens. Texts are in `i18n.ts`, colours at the top of `styles.css` |

## Security in brief

Passwords are hashed with scrypt. Sessions, links and API tokens are stored only as hashes. Cookies are HttpOnly, SameSite and, on HTTPS, Secure. Changes need a header that other websites cannot send. A strict content security policy is set, all queries are parameterised, sign-in is rate limited with a lockout, uploads are always served as downloads, and webhooks cannot reach private addresses. Sign-ins and admin actions are written to the `audit_log` table.

Access is decided in PostgreSQL, not only in the app. Each request runs as a limited database role that is told who is asking, and row-level security returns only the rows that person may see. A query that forgets a filter still shows nothing extra. That role cannot read password hashes, sign-in codes or webhook secrets. When you add a table with an `org_id`, give it a policy as in `003_teams.sql`; a test fails if you forget.

`npm test` includes attacks on every route as an outsider, a member, a requester and a removed person (`test/security.test.ts`).

Known limits: codes by email protect less than an authenticator app, because whoever controls the inbox can also reset the password. There is no single sign-on yet, uploads are not virus-scanned, photos keep their hidden details such as location, rate limits are counted per app process, and there is no billing.
