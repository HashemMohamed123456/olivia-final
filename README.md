# Filobatir & Olivia — Personalized Engagement Invitations

A complete starter web app with:
- Admin login
- Excel guest import (`.xlsx` / `.xls`)
- One random, hard-to-guess URL per guest
- Personalized invitation page
- One photo of the couple together
- RSVP tracking (accept / decline)
- Admin guest list and RSVP totals
- Excel export where each guest's name is a clickable hyperlink to their own invitation (plus the full URL and RSVP status)

## Event details currently configured
- Filobatir & Olivia
- Friday, 8 January 2027
- 7:00 PM
- Life Eye Resort
- Blush pink and ivory theme

The venue is shown as text only for now.

## 1. Run on your computer

Install Node.js 20 or later. Then, in this project folder:

```bash
npm install
```

Copy `.env.example` to `.env` and change at least:
- `ADMIN_PASSWORD` to a strong private password
- `SESSION_SECRET` to a long random string

For local testing, keep `BASE_URL=http://localhost:3000` and `NODE_ENV=development`.

Start the app:

```bash
npm start
```

Open:
- Invitation admin: http://localhost:3000
- Health check: http://localhost:3000/health

Sign in with the password in your `.env` file.

## 2. Prepare the Excel file

The first worksheet must contain a column named `Guest Name` or `Name`.

Example:

| Guest Name |
|---|
| Ahmed Mohamed |
| Sara Hassan |
| Omar Khaled |

Download `guest-list-template.xlsx` from the admin dashboard, add names, and upload it. Every non-empty row creates its own unique invitation URL. Re-importing the same spreadsheet creates new invitation records; it does not update existing guests.

## 3. Add the photos later

In the admin dashboard, upload one photo of Filobatir and Olivia together. JPG, PNG and WebP are supported (8 MB max per image).

## 4. Hosting / sharing with guests

The app must be hosted on a public HTTPS web address before guests can open links on their phones. A local `localhost` link works only on your own computer.

For a simple deployment, use a Node.js host that supports a persistent disk. This app stores its SQLite database in `data/` and photos in `uploads/`; attach persistent storage to both folders (or the project root) so guest records and photos survive redeployments. Do not use an ephemeral filesystem for production.

Set these environment variables on the host:
- `STORAGE_DIR=` the mount path of your persistent disk (for example `/var/data`). The app stores `data/` and `uploads/` inside it.
- `NODE_ENV=production`
- `BASE_URL=https://your-real-domain`
- `ADMIN_PASSWORD` (strong unique password)
- `SESSION_SECRET` (long random secret)
- `PORT` (usually supplied by the host)

After deployment, open the public admin URL, upload the guest Excel file, and export the generated links. Send each link privately to its intended guest.

## 4b. Free hosting on Render (PostgreSQL database)

Free hosts erase local files whenever they restart, so on a free host the app keeps everything
(guests, replies and the couple photo) in a free PostgreSQL database instead.

1. Render -> New + -> **PostgreSQL**: name `invitation-db`, region Frankfurt, plan **Free**. Copy its **Internal Database URL**.
2. Render -> New + -> **Web Service** (same region), plan **Free**, build `npm install`, start `npm start`.
3. Environment variables:
   - `NODE_ENV` = `production`
   - `DATABASE_URL` = the Internal Database URL from step 1
   - `ADMIN_PASSWORD` = your strong password
   - `SESSION_SECRET` = a long random string
4. `BASE_URL` is optional on Render: the app uses Render's own address automatically.

Backups: click **Export Excel** regularly. If the database is ever lost, import that same Excel file again and every
guest gets back the same link and the same reply.

Free-tier notes: the free web service sleeps after ~15 minutes without visitors (the first visit then loads slowly), and
Render's free database expires after a limited time (check Render's current free-tier rules).

Alternative: use a free **Neon** PostgreSQL database (neon.com, no card, no time limit) and paste its connection string
into `DATABASE_URL` instead of Render's database.

## Important notes

- Keep the admin URL and password private.
- Do not share the original Excel file publicly; it contains guest names.
- Each invitation URL is a bearer link: anyone who receives or forwards it can open that guest's invitation.
- This starter uses Express's default in-memory session store. For a high-traffic or multi-instance production deployment, replace it with a persistent session store.
- Back up the `data/` and `uploads/` folders regularly.
- Before sending invitations, confirm the venue details.
