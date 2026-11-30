# Hunt Board

A phone-friendly sign-in board for the hunting club: hunters pin in and out of stands on the property map, guests can be pinned in at several stands, and harvests (buck, doe, pig) are logged with weight, points and an optional photo.

Runs as a single Cloudflare Worker with a D1 database. No accounts: a **club PIN** opens the board, and an **admin PIN** unlocks Setup (hunters, stands, map, club PIN, clear all pins, delete harvests).

## Files

| Path | What it is |
|---|---|
| `src/index.html` | The app page (layout, styles, phone UI) |
| `src/worker.js` | The server: PIN sign-in, API, database |
| `assets/` | Default map, home-screen icons, starting stands and hunters (`seed.json`) |
| `build.mjs` | Combines everything into one file |
| `dist/worker.js` | **The file you paste into Cloudflare** (built, committed for convenience) |

After changing anything in `src/` or `assets/`, run `node build.mjs` to rebuild `dist/worker.js`.

## Deploy (Cloudflare dashboard)

1. **D1 database:** Storage & Databases → D1 SQL Database → Create Database → name it `hunt-board`. No SQL needed; the app creates its tables on first run.
2. **Worker:** Workers & Pages → Create application → Start with Hello World! → name it `hunt-board` → Deploy.
3. **Code:** open the Worker → Edit code → replace `worker.js` with the contents of `dist/worker.js` → Deploy.
4. **Database binding:** Worker → Bindings → Add binding → D1 database → variable name `DB` → choose `hunt-board`.
5. **PINs:** Worker → Settings → Variables and Secrets → add secrets `USER_PIN` (club PIN) and `ADMIN_PIN` (admin only) → Deploy.
6. Open `https://hunt-board.<your-subdomain>.workers.dev`, sign in with the admin PIN, and share the link + club PIN. On phones use **Add to Home Screen**.

## Notes

- The starting stands and hunters in `assets/seed.json` load only once, into an empty database.
- Changing the club PIN in Setup overrides `USER_PIN` and signs hunters out until they enter the new one.
- 8 wrong PINs from one connection locks it out for 15 minutes.
- Photos and the uploaded map are stored in D1 (resized on the phone before upload).
