# Architecture

One deployable Node.js process with separate modules. PostgreSQL holds the truth. Redis holds things that are fast-changing or replaceable: rider positions, the job queue, live messages and rate limits.

```mermaid
flowchart LR
  C[Customer] -->|orders, support| API
  R[Restaurant] -->|status| API
  D[Rider] -->|pings, accept| API
  P[Payment provider] -->|signed webhook| API
  API[Order API] -->|orders, offers| PG[(PostgreSQL)]
  API -->|READY: add job| Q[(Redis: BullMQ queue)]
  Q --> W[Dispatch worker]
  W -->|nearest riders| GEO[(Redis: GEO)]
  W -->|lock order, create offer| PG
  API -->|ping| GEO
  API -->|publish| PS[(Redis: pub/sub)]
  PS --> S[Tracking gateway]
  S -->|SSE| C
  API -->|tool calls| AI[Groq, then Gemini]
```

## Modules

| Folder in `src/modules` | Job |
|---|---|
| `auth` | Register, log in, JWT, role checks |
| `orders` | Order creation, state machine |
| `payments` | Webhook signature and processing |
| `locations` | Rider positions in Redis |
| `dispatch` | Queue worker, offers, accept and decline |
| `tracking` | ETA, pub/sub hub, SSE stream |
| `support` | Facts, delay reasons, AI, fact check |
| `eval` | Test actors, behind `EVAL_HOOKS_ENABLED` |

## Data model

```mermaid
erDiagram
  users ||--o| riders : "is a"
  users ||--o| restaurants : "is a"
  users ||--o{ orders : places
  restaurants ||--o{ orders : receives
  riders ||--o{ orders : carries
  orders ||--o{ offers : "offered as"
  riders ||--o{ offers : gets
  orders ||--o{ order_events : "has history"
  orders ||--o{ payment_events : "paid by"
```

| Rule | Enforced by the database with |
|---|---|
| One order per idempotency key | `UNIQUE (customer_id, idempotency_key)` |
| One live offer per order | Unique index on `offers(order_id)` where `PENDING` |
| One winning rider per order | Unique index on `offers(order_id)` where `ACCEPTED` |
| Rider never over capacity | `CHECK (slots_used BETWEEN 0 AND capacity)` |
| Each payment event counts once | Provider's event id is the primary key |

Money is stored as whole paise, because decimals lose precision.

## How dispatch works

1. `READY` is saved, then a job with the order id goes into the queue. The HTTP request ends there.
2. The worker asks Redis for online riders within 5 km, nearest first.
3. In one transaction it locks the order, picks the first rider with a free slot, reserves the slot and creates an offer that lasts 30 seconds.
4. It schedules another job for when the offer expires. That job closes the offer, frees the slot and asks the next rider. Riders already asked go to the back of the line.
5. With no rider available, it retries every 2 seconds for up to 10 minutes. The order then stays `READY` and shows up in `/api/ops/delays`.

### How double assignment is prevented

- **Order lock.** Offering, accepting, declining, expiring and cancelling all start with `SELECT ... FOR UPDATE` on the order row. Decisions about one order happen one at a time.
- **Reserved slots.** An offer takes one of the rider's slots immediately. A rider never holds more offers and orders than they can carry, so accepting cannot exceed capacity.
- **Database constraints.** The unique indexes and the `CHECK` refuse bad data even if the code has a bug.

The queue only decides *when* to look at an order. A job that runs twice or late is harmless, because PostgreSQL decides what happens.

Locks are always taken in the same order, first the order and then the rider. `SKIP LOCKED` makes parallel dispatches take different riders instead of waiting for each other.

### A rider accepts after the timeout

They get `409 OFFER_NOT_AVAILABLE`. The check runs after getting the order lock and uses the database's `clock_timestamp()`. If accept and expiry arrive together, one gets the lock first and the other sees its result. A slow expiry job makes no difference, because the time itself is checked.

### If something crashes

At startup, and whenever Redis reconnects, the worker finds `READY` orders without a rider and queues them again. Losing all of Redis therefore delays an order but does not lose it.

### Batching

If a rider within range is still waiting at the same restaurant for an order going within about 1 km, they are asked first. One trip then serves both.

## How location writes scale

- A ping writes only to Redis: one `GEOADD` and one `ZADD` in a single round trip. PostgreSQL is not touched.
- Each ping overwrites the last one, so storage depends on the number of riders, not the number of pings.
- 1,000 riders pinging every 5 seconds is 200 writes per second, a small load for one Redis.
- Riders silent for 60 seconds are ignored in searches and later removed.
- To grow further, use one GEO key per city, so load can be spread over several Redis servers.

## Live tracking and ETA

Status changes and pings are published through Redis pub/sub, so the stream works even if the rider and the customer are connected to different servers. The stream subscribes before reading the order, so a change in between is not missed.

The ETA adds up the time for each remaining stage: cooking, finding a rider, riding to the restaurant, handover and the trip. Distance is a straight line times 1.3, at 20 km/h.

## Payments

The signature covers the timestamp and the exact bytes received. It is compared in constant time, and anything older than 5 minutes is refused. The amount must match the order total. A repeated event returns 200 without being processed again, so the provider stops resending it.

## AI support

1. The server loads the order, checks permission and builds a set of facts.
2. The AI calls tools to read those facts. The tools take no parameters, so the AI cannot ask about another order.
3. A fact check rejects answers that claim another status, call an on-time order late, or contain a number that is not in the facts.
4. If Groq fails or is rejected, Gemini is tried. If both fail, a plain answer is built from the same facts.

The `status` field always comes from the database. Delay reasons are decided by rules, so ops gets the same reason every time.

## Trade-offs

| Choice | Benefit | Cost |
|---|---|---|
| API and worker in one process | Simple, fits free hosting | They share CPU. The worker can be split out, since they only talk through the queue |
| SSE instead of WebSocket | Plain HTTP, one direction is enough | Riders send pings as separate requests |
| Reserving a slot at offer time | Capacity is always safe | An unanswered offer blocks a slot for up to 30 seconds |
| `SKIP LOCKED` | Fast under load | A rider being processed at that instant may be skipped for the next nearest |
| Straight-line ETA | No paid map service | Ignores traffic and real roads |
| Item prices come from the client | No menu in the brief | A real app must look prices up in a menu |
| Position history is not stored | Tiny, fast writes | No route replay |
| Fact check uses English patterns | Fast and predictable | It rejects some correct answers, which then use the plain answer |
