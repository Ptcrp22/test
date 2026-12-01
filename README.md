# Simple Chat

Realtime chat room with nicknames and a typing indicator. No dependencies (Node 18+).

## Run locally
    node server.js
Open http://localhost:3000. Others on the same Wi-Fi can use http://<your-LAN-IP>:3000.

## Put it online
Deploy this folder to any Node host (Render, Railway, Fly.io, a VPS). Start command: `node server.js`.
The host provides `PORT` automatically. Set `DATA_DIR` to a persistent disk path to keep history across restarts
(on free tiers without a disk, history resets on each restart).

## Notes
- Identity is a random ID stored in each browser (no login). Anyone with the URL can chat and change their own nickname.
- Keeps the last 500 messages.

## Room password
Set the environment variable `ROOM_PASSWORD` (on Render: service > Environment > Add Environment Variable).
Do not write the password in the code or in GitHub. If it is not set, the room is open to anyone with the link.
Locally: `ROOM_PASSWORD=secret node server.js`

## Permanent history with Supabase (free)
1. Create a Supabase project, then run `schema.sql` in SQL Editor.
2. Set these environment variables on the host (never in GitHub):
   - `SUPABASE_URL` = Project URL (https://xxxx.supabase.co)
   - `SUPABASE_SECRET_KEY` = the secret key (sb_secret_...) from Project Settings > API Keys
3. Without these two variables the app falls back to a local file.
Free Supabase projects pause after about a week with little activity; open the project in the dashboard to resume it.

## Password on every visit, delete messages
- The password is asked on every page load or refresh (the session is kept only in memory).
- Each person can delete their own messages with the "ลบ" link under them.
- Optional: set `ADMIN_PASSWORD` to show a "ล้างแชท" button that clears the whole chat when that password is entered.
