# Krikbuzz Live

Mobile-first live cricket match centre with authentication, WebSocket replay, predictions, chat, leaderboard and grounded match Q&A.

## Run

```bash
npm install
npm run build
npm start
```

Open `http://localhost:3001`.

## Environment

Copy `.env.example` to `.env`. Provider keys and Redis are optional:

- `AI_ENDPOINT` and `AI_API_KEY` enable OpenRouter-compatible AI; local commentary and moderation fallbacks remain when absent.
- `AI_MAX_CALLS_PER_MINUTE` and `AI_MAX_CALLS_PER_DAY` cap provider calls per process; defaults are 4 and 60. Counters reset on restart, so these are usage safeguards, not billing limits.
- `REDIS_URL` enables Redis Pub/Sub across server instances.
- `DATABASE_URL` enables normalized PostgreSQL persistence for users, matches, balls, predictions, chat and push subscriptions.
- `ADMIN_EMAIL` and `ADMIN_PASSWORD` bootstrap a server-side admin account.
- `JWT_SECRET` should be a long random value in production.

## Scaling

Set up PostgreSQL (for example, Neon) and provide `DATABASE_URL` to persist normalized records across restarts. A new empty database is initialized with a clean demo match; existing local `data.json` records are not copied to PostgreSQL. OpenRouter-compatible providers can be configured through `AI_ENDPOINT`, `AI_API_KEY`, and `AI_MODEL`.

Redis currently fans events out between WebSocket processes, but the demo simulator and in-memory state are not coordinated with a distributed leader/lock. Run one application instance for the demo; multi-instance simulation needs shared state coordination before it is safe.

## Deployment

The included Dockerfile builds the frontend and starts the Node server on port `3001`. Deploy the container to Render, Railway, Fly.io or another container host, then set environment variables.

For PostgreSQL, set `DATABASE_URL`; the application creates the normalized tables automatically. `database/postgres.sql` is provided for manual setup.
For Web Push, set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT`.

The demo completes an innings after 20 overs or 10 wickets, generates a three-highlight summary asynchronously, and begins a new innings while retaining a match-wide increasing ball sequence.

## API contract

- `GET /api/health`
- `POST /api/auth/signup`
- `POST /api/auth/login`
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>`
- `POST /api/matches/:id/predictions`
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat`
- `POST /api/matches/:id/ask`
- `POST /api/matches/:id/simulate` (admin)
- WebSocket: `/ws?matchId=demo&since=<seq>`

The demo match emits a sequenced ball every 2.5 seconds and persists data to `data.json`.
