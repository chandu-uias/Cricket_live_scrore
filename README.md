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

- `AI_ENDPOINT` and `AI_API_KEY` enable provider AI; safe fallbacks remain when absent.
- `REDIS_URL` enables Redis Pub/Sub across server instances.
- `ADMIN_EMAIL` and `ADMIN_PASSWORD` bootstrap a server-side admin account.
- `JWT_SECRET` should be a long random value in production.

## Scaling

Start Redis and set `REDIS_URL` on every instance. Ball and chat events are published to Redis and delivered to WebSocket clients by each instance. The live ball sequence is stored in append-only match data and replay is resolved from `since`.

## Deployment

The included Dockerfile builds the frontend and starts the Node server on port `3001`. Deploy the container to Render, Railway, Fly.io or another container host, then set environment variables.

For PostgreSQL, set `DATABASE_URL` and optionally run `database/postgres.sql`. The application creates the state table automatically.
For Web Push, set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT`.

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
