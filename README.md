# Krikbuzz Live

A mobile-first live cricket match centre with a continuously simulated demo match, ball-by-ball replay, predictions, fan chat, leaderboard, and match Q&A.

## Feature status

| Feature | Status |
| --- | --- |
| Fan signup/login and server-enforced fan/admin roles | Implemented. Public signups receive the `fan` role; admin credentials are configured privately with environment variables. |
| Live scoreboard and sequenced ball feed | Implemented. The demo simulator emits a ball every 2.5 seconds and score overs count legal balls only. |
| WebSocket delivery and reconnect replay | Implemented. `/ws` accepts `matchId` and `since`; stored balls after that sequence are replayed in order. |
| Predictions and leaderboard | Implemented. One prediction per fan, innings, and over; exact bucket scores 10 points and an adjacent bucket scores 3. |
| Fan chat | Implemented. Authentication and a five-message-per-ten-seconds limit are enforced per server process. Moderation uses local checks and optional provider moderation. |
| Ask the match | Implemented for stored score, top scorer, wickets, overs, and boundary facts. Unsupported questions are refused; answers are composed from stored match data. |
| AI commentary and innings summary | Optional provider integration. Generated content is accepted only when it matches precomputed, data-grounded text; local fallbacks work without a provider key. |
| PWA and wicket notifications | PWA assets are included. Push delivery requires VAPID keys, browser permission, and a supported browser. |
| Multi-instance operation | Not production-ready. Use one application instance; Redis pub/sub does not coordinate simulator leadership or shared in-memory state. |

## Run locally

Install dependencies, copy the example environment file, configure the required values, and start the server:

```powershell
npm ci
Copy-Item .env.example .env
npm run build
npm start
```

On macOS or Linux, use `cp .env.example .env` instead. Open `http://localhost:3001`.

Set a strong `JWT_SECRET` before running in production. To create an admin at startup, set `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Without `DATABASE_URL`, the app uses the local `data.json` file; that file is ignored by Git and may not persist on a hosted container.

## Test accounts

There are no shared or hard-coded public test passwords. Create a fan account with **Sign up** in the app. The admin account is bootstrapped from `ADMIN_EMAIL` and `ADMIN_PASSWORD`; set these privately in your local `.env` or the hosting provider's environment settings. Do not publish admin credentials in this repository.

## Environment variables

See [`.env.example`](./.env.example) for the complete template.

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port; the host may provide this automatically. |
| `JWT_SECRET` | Secret used to sign bearer tokens. Use a strong, private value in production. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Privately bootstrap the server-side admin account. |
| `DATABASE_URL` | PostgreSQL connection string. PostgreSQL tables are created automatically. |
| `AI_ENDPOINT`, `AI_API_KEY`, `AI_MODEL` | Optional OpenAI-compatible AI provider configuration. The example model is `openai/gpt-4o-mini`; check provider pricing before enabling it. |
| `AI_MAX_CALLS_PER_MINUTE`, `AI_MAX_CALLS_PER_DAY` | Per-process provider-call safeguards; defaults are 4 and 60. They are not billing limits. |
| `REDIS_URL` | Optional Redis Pub/Sub for WebSocket event fan-out. It does not make multi-instance simulation safe. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Optional Web Push configuration for wicket notifications. |

For PostgreSQL persistence, use Neon or another PostgreSQL service and set `DATABASE_URL` in the host dashboard. A new empty database is initialized with a clean demo match; an existing database is loaded as-is. The app creates the normalized tables described in [`database/postgres.sql`](./database/postgres.sql).

## AI usage and logging

- Commentary requests contain the ball's batter, runs, wicket flag, and a small allowlist of permitted sentences. The ball is broadcast without waiting for the provider; only an exact allowed sentence is accepted.
- Chat text is sent to the configured provider for moderation when provider credentials are configured. Local keyword checks run first. Without provider credentials, moderation falls back to those local checks.
- For Ask the match, the provider may classify the question into a supported intent. The answer itself is calculated from stored match data; unsupported questions receive a fixed refusal.
- Innings-summary prompts contain precomputed highlights. The result is accepted only if it exactly matches the three allowed highlights; otherwise a local fallback is used.
- Provider calls are limited per process to 4 per minute and 60 per day by default. Counters reset when the process restarts, are not shared across instances, and are not a billing cap.
- The application does not keep a durable per-request AI audit log. It emits a warning when the local usage cap is reached and uses fallbacks where available. Provider use can incur charges; review the provider's current pricing and account limits.

## Deploy on Render

The [Render Blueprint](./render.yaml) creates the Docker web service and generates `JWT_SECRET`. After applying it, set `DATABASE_URL`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` in the service's **Environment** settings. The Blueprint prompts for the admin values but does not configure the Neon URL. Keep all credentials out of Git.

The free Render instance may spin down while idle. The first request can take longer while it starts. Run one app instance for this demo.

## API contract

These contract paths and names are used by the app:

- `GET /api/health` -> `{ "status": "ok" }`
- `POST /api/auth/signup`
- `POST /api/auth/login`
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>`
- `POST /api/matches/:id/predictions`
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat`
- `POST /api/matches/:id/ask`
- `POST /api/matches/:id/simulate` (admin only)
- `POST /api/matches/:id/reset` (admin only; resets match, balls, predictions, chat, and push subscriptions)
- WebSocket: `/ws?matchId=<id>&since=<seq>`; ball packets have `type: "ball"` and an increasing integer `seq`.

Additional routes include `GET /api/matches/:id/chat`, `GET /api/matches/:id/innings-summary`, and the `/api/push/*` routes.

## Tests

```bash
npm test
npm run build
```

`npm test` includes contract and behavior tests; tests requiring a running server skip when it is unavailable. For the 50-client WebSocket replay/fan-out check, start the app with admin credentials configured and run:

```bash
npm run test:ws
```

Set `TEST_URL` to target a non-default server. The WebSocket check creates one simulated ball and requires a working admin account.

## Scaling and known limitations

PostgreSQL stores normalized records, but each server process also loads application state into memory. Redis currently distributes WebSocket events only: it does not provide shared state, simulator leader election, or cross-instance rate limiting. Multiple app instances can therefore diverge or run duplicate simulators. Durable multi-instance operation needs shared state and coordinated simulation before scaling out.

See [`ARCHITECTURE.md`](./ARCHITECTURE.md) for the component diagram, data model, and trade-offs.
