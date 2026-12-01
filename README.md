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
