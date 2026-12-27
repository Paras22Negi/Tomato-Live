# Tomato Live

Order dispatch and live tracking backend for a food delivery app. When food is ready, the nearest free rider gets an offer within seconds. An order never goes to two riders, a rider never carries more than their capacity, and customers watch the rider move with a live ETA.

- **Live:** https://tomato-live-s3xl.onrender.com (API docs at [/docs](https://tomato-live-s3xl.onrender.com/docs), OpenAPI JSON at `/docs/json`)
- **Design, data model and trade-offs:** [ARCHITECTURE.md](ARCHITECTURE.md)
- **Stack:** Node.js 24, Fastify, PostgreSQL, Redis, BullMQ

## Run it locally

You need Node.js 22 or newer, and Docker.

```bash
npm install
cp .env.example .env      # then set JWT_SECRET (the command is in the file)
npm run services          # starts PostgreSQL and Redis
npm run dev               # http://localhost:3000/docs
```

| Command | What it does |
|---|---|
| `npm test` | All tests, in a separate `tomato_test` database |
| `npm run simulate` | 200 orders and 100 moving riders against the running server |
| `node --env-file=.env scripts/mock-payment.js <order id> <amount>` | Plays the payment provider |

To run the simulator against a deployment: `BASE_URL=https://... ORDERS=300 SECONDS=120 npm run simulate`

**Measured on the live free-tier deployment** (300 orders, 100 riders, 2 minutes): 300 delivered, 0 double assignments, 0 riders over capacity. Time from READY to the rider seeing the offer: median 1.0 s, 95th percentile 2.0 s, with riders checking once per second.

## Test logins

Created when `DEMO_ACCOUNTS=true`. The password is `tomato-demo-1` for all of them.

| Role | Email |
|---|---|
| Customer | `customer@tomato.demo` |
| Restaurant | `restaurant@tomato.demo` |
| Rider | `rider@tomato.demo` |
| Admin | `admin@tomato.demo` |

Log in with `POST /api/auth/login`, then send `Authorization: Bearer <token>`. `POST /api/eval/actors` also creates ready-to-use actors with tokens.

## Main endpoints

| Endpoint | Who | Purpose |
|---|---|---|
| `POST /api/orders` | customer | Place an order. Needs an `Idempotency-Key` header |
| `GET /api/orders/:id` | people on the order | Order, rider position and ETA |
| `POST /api/orders/:id/status` | restaurant, rider, customer | Move the order: `{"status": "READY"}` |
| `GET /api/orders/:id/track` | people on the order | Live events (SSE) |
| `POST /api/riders/:id/location` | that rider | Location ping: `{"lat", "lng"}` |
| `GET /api/riders/:id/offers` | that rider | Open offers |
| `POST /api/riders/:id/offers/:offerId/accept` or `/decline` | that rider | Answer an offer |
| `POST /api/payments/webhook` | payment provider | Signed `payment.succeeded` event |
| `POST /api/support/ask` | people on the order | `{"question", "order_id"}` |
| `GET /api/ops/delays` | admin | Late orders grouped by reason |

**Order body:** `{"restaurant_id", "items": [{"name", "quantity", "price"}], "dropoff": {"lat", "lng"}}`. Prices are in rupees, and the server computes `total`. `dropoff` defaults to the restaurant's location.

**Status rules**

| From | To | Who |
|---|---|---|
| PLACED | ACCEPTED (only after payment) | restaurant |
| ACCEPTED | READY | restaurant |
| READY | PICKED_UP (only with a rider assigned) | the assigned rider |
| PICKED_UP | DELIVERED | the assigned rider |
| PLACED | CANCELLED | customer, restaurant |
| ACCEPTED, READY | CANCELLED | restaurant |

An admin can make any legal move. Any other move returns 409.

**Live tracking:** the stream sends a `status` event at once and on every change, and a `location` event for each rider ping. Each event carries `{order_id, status, rider: {id, lat, lng}, eta_seconds, eta_at, at}`. It ends after DELIVERED or CANCELLED.

```bash
curl -N -H "Authorization: Bearer $TOKEN" http://localhost:3000/api/orders/$ORDER_ID/track
```

**Errors** always look like this:

```json
{"error": {"code": "ILLEGAL_TRANSITION", "message": "...", "details": null, "request_id": "req-1"}}
```

## Feature status

| Requirement | Status |
|---|---|
| M1 Auth, roles, validation, errors | Done |
| M2 State machine, idempotent creation | Done |
| M3 Rider locations, offline after 60 s | Done (Redis GEO) |
| M4 Dispatch with 30 s offers | Done |
| M5 Live tracking and ETA | Done (SSE) |
| M6 Signed payment webhook | Done |
| M7 AI support and delay reasons | Done |
| G1 Race tests | Done ([dispatch.test.js](test/dispatch.test.js)) |
| G2 Simulator | Done ([simulate.js](scripts/simulate.js)) |
| Bonus: batching two orders on one route | Done |
| Bonus: rate limiting | Done |
| Bonus: surge-aware assignment | Not built |

## Deploy

[render.yaml](render.yaml) describes the deployment: one free Render web service, one free Render Key Value (Redis), and a Neon PostgreSQL database.

1. In Render, choose **New > Blueprint** and pick this repository.
2. Enter `DATABASE_URL` (Neon's pooled connection string), `GROQ_API_KEY` and `GEMINI_API_KEY` when asked.
3. Point an uptime monitor at `/health` every 5 to 10 minutes. Free services sleep after 15 idle minutes, and a sleeping server cannot dispatch.

Database migrations run automatically at startup.

## AI usage log

Built with Claude Code (Claude Opus).

| Area | How AI was used |
|---|---|
| Design | AI proposed the stack, the locking design and the build order |
| Code and tests | AI wrote the code, tests, simulator and these documents |
| Checking | AI ran the tests and simulations, removed a lock to confirm the race tests fail without it, and killed the server mid-dispatch to check recovery |
| My part | Requirements, accounts and hosting choices, and studying the code step by step |

At runtime, `/api/support/ask` uses Groq (`openai/gpt-oss-120b`), then Gemini as a backup.
