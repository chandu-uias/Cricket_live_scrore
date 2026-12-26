# Architecture

## Component diagram

```mermaid
flowchart LR
    Browser["Mobile browser<br/>React + Vite + PWA"]
    API["Express REST API"]
    Auth["JWT auth<br/>bcrypt password hashes"]
    Runtime["Match state in Node process"]
    Simulator["Demo simulator<br/>one ball every 2.5 seconds"]
    WS["WebSocket hub<br/>/ws replay + live fan-out"]
    Store["server/store.js"]
    PG[("PostgreSQL")]
    JSON[("data.json fallback")]
    AI["Optional OpenAI-compatible provider"]
    Redis[("Optional Redis Pub/Sub")]

    Browser -->|"HTTPS / JSON"| API
    Browser <-->|"WebSocket"| WS
    API --> Auth
    API --> Runtime
    Simulator --> Runtime
    Runtime --> Store
    Store -->|"DATABASE_URL configured"| PG
    Store -->|"otherwise"| JSON
    Runtime -.->|"grounded prompts"| AI
    API -->|"ball and chat events"| WS
    WS <-->|"optional event relay"| Redis
```

The REST API and WebSocket server run in the same Node process. The browser loads match state over HTTP, then opens `/ws?matchId=<id>&since=<seq>`. The server sends stored balls with larger sequence numbers in ascending order before subsequent live events. The client tracks the latest sequence and ignores duplicate or older ball packets.

## Data model

The PostgreSQL schema is defined in [`database/postgres.sql`](./database/postgres.sql).

| Table | Purpose and important constraints |
| --- | --- |
| `users` | User identity, bcrypt password hash, and `fan`/`admin` role. Email is unique case-insensitively. |
| `matches` | Teams, current aggregate score, status, current innings, and JSONB innings summaries. |
| `balls` | Per-delivery facts and commentary. `(match_id, seq)` is the primary key; `legal` distinguishes legal balls for over calculations. |
| `predictions` | One prediction per user, match, innings, and over. The bucket is restricted to `0-5`, `6-10`, or `11+`; `points` is filled when scored. |
| `chat_messages` | Moderated chat text, author, match, and timestamp. |
| `push_subscriptions` | Web Push subscription JSON keyed by endpoint and associated with a user. |

The store loads these records into the process's working state and persists changes in a PostgreSQL transaction. Without `DATABASE_URL`, the same state shape is read from and written to the ignored local `data.json` file.

## Main flows

### Authentication and roles

Signup hashes the password with bcrypt and assigns the `fan` role. An admin account is bootstrapped from `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Login issues a signed bearer token; middleware validates it, and the simulation route separately requires the `admin` role.

### Live delivery and replay

The simulator appends a monotonically sequenced ball, recalculates the current score using legal deliveries, persists the state, and broadcasts the ball. Commentary generation runs asynchronously after the ball broadcast and is sent as a separate commentary event. On connection, the WebSocket handler uses `since` to replay missed balls in sequence order.

### Predictions and chat

Predictions target the next over and are unique per fan/match/innings/over. After an over completes, predictions are scored: 10 points for the exact run bucket and 3 for an adjacent bucket. Chat requires a bearer token, passes moderation, and is limited to five messages per ten seconds per process before it is persisted and broadcast.

### AI boundaries

AI is optional. Commentary and summary output must exactly match text derived from ball/innings facts. Ask the match uses an optional model only to classify a question; supported numeric answers are assembled from stored match records, and unsupported questions are refused. Provider-call limits and chat rate limits are in-memory and reset on process restart.

## Trade-offs and limitations

- **Single-instance demo:** Match state and the simulator live in one Node process. Run a single app instance. Redis relays WebSocket events but does not coordinate shared state, simulator ownership, or rate limits.
- **Persistence:** PostgreSQL uses normalized tables, while each process loads application data into memory. The local JSON fallback is useful for development but may not survive hosted-container restarts.
- **Provider availability and cost:** Local fallbacks keep core demo behavior available without AI credentials. Provider limits are process-local safeguards, not billing controls; provider calls may incur charges.
- **Moderation:** Without an AI provider, moderation is a limited local keyword check rather than comprehensive abuse detection.
- **Hosted free tier:** A sleeping free instance can delay the first request and pause the demo until the service wakes.
- **Push notifications:** Wicket pushes require VAPID configuration, browser permission, and browser support.
