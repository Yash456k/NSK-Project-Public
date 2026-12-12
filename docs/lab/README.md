# The last slot

A player wants 6–7 pm. A second wants 6:30–7:30 pm. Even though they start at different times, only one can have the middle half hour. A unique index on start time alone misses that case.

[Play a burst](https://yash456k.github.io/NSK-Project-Public/race.html) · [Replay file](replay.html) · [Raw evidence on GitHub Actions](https://github.com/Yash456k/NSK-Project-Public/actions/runs/48993582663) · [All four trials](summary.json) · [Reservation code](../../lab/inventory.js)

To see the requests arrive side by side, open the replay file on GitHub, choose **Download raw file** and open the saved HTML in a browser. It works offline. Choose a workload and press **Replay**.

## What changed

Both paths accept identical JSON over HTTP. Three separate Node.js processes share a disposable MongoDB replica set. A fourth process sends the requests round-robin. Requests for the same court reach different workers. There is no shared application lock or cache of sold slots.

- **Direct** sends one MongoDB `findOneAndUpdate` command per request.
- **Batched** groups up to 64 offers for the same court-day on one worker. The worker starts a 2 ms timer when the first offer arrives and flushes earlier if full. The event loop can delay a timer. Each group becomes one ordered update pipeline.

A document holds 24 half-hour units for a single court-day. Each stage checks all units in the requested range. If every unit is free it assigns all of them to the ticket. Otherwise it leaves the document unchanged. Competing workers go through the same atomic document update. Both paths use the returned document to answer every caller.

During one opening, ownership can only grow. If the first offer for an exact range wins, every later offer for that range encounters a taken unit. If the first loses, that blocking unit remains occupied. The batch can therefore omit duplicate stages for that exact range. It still returns each caller's own result. A failed database command fails the batch. No caller receives a conflict just because storage was unavailable.

This reasoning depends on a fixed opening. The model has no mid-burst cancellation, expiry, holds spanning multiple court-days or payment provider. The [separate inventory tests](../../tests/inventory.test.js) cover hold expiry and confirmations. The live app uses a different transaction model. The lab is a design experiment, not a drop-in replacement.

## Three ways to try to break it

Every burst starts with empty boards and 500 distinct attempts. The seeded shuffle fixes which offers go to each worker. Arrival order inside the server and winner identities can vary.

| Workload | Bursts per design | Offers in each burst | Required outcome |
|---|---:|---|---:|
| One slot | 400 | Everyone requests the same two units | 1 accepted |
| Overlapping slots | 400 | 250 want one hour. The remaining 250 contest 48 windows on six other courts. Each offer spans one to three units and must touch the middle unit of its window. | 49 accepted |
| All slots open | 200 | 500 distinct half-hours across 21 court-days | 500 accepted |

The last workload makes rejecting everything a losing strategy. Across both designs, the [recorded run](https://github.com/Yash456k/NSK-Project-Public/actions/runs/48993582663) saw 240,000 accepted reservations, 760,000 justified conflicts, zero unexpected HTTP outcomes and zero overlapping winners.

## Measured results

Four trials, seed `456`, on a single Linux x64 GitHub Actions runner with four available CPUs, Node.js 22.23.5 and MongoDB 7.0.24. Each pair uses the same offers and alternates which design runs first. The exact [runner revision](https://github.com/Yash456k/NSK-Project-Public/tree/71b2cd54c1748cd524231e42ec6c32577a25ba9e) produced the archived data.

| Workload | Design | Accepted / attempts | DB commands | p50 ms | p95 ms | p99 ms | Accepted p95 ms |
|---|---|---:|---:|---:|---:|---:|---:|
| One slot | Direct | 400 / 200,000 | 200,000 | 80.2 | 117.3 | 164.4 | 56.6 |
| One slot | Batched | 400 / 200,000 | 8,412 | 33.8 | 43.3 | 56.2 | 36.3 |
| Overlapping | Direct | 19,600 / 200,000 | 200,000 | 80.7 | 115.1 | 127.5 | 79.4 |
| Overlapping | Batched | 19,600 / 200,000 | 35,963 | 46.2 | 58.1 | 63.2 | 53.3 |
| All open | Direct | 100,000 / 100,000 | 100,000 | 87.6 | 129.9 | 148.0 | 129.9 |
| All open | Batched | 100,000 / 100,000 | 40,757 | 65.5 | 82.7 | 91.6 | 82.7 |

**What the numbers mean.** The client times each request from dispatch through parsing the response, including local socket queueing. Percentiles use nearest rank over raw observations, pooled across trials within a workload and design. The driver counts reservation commands, including attempts that find a conflict. They are not counts of modified documents or disk writes. Both paths use the same conditional update, with automatic driver retries disabled.

**What could change the result.** These synchronized bursts favor batching. At low arrival rates the timer can add latency without saving a command. Each wave drains fully before reset. This does not measure continuous arrival rates or end-user latency. Each worker has a 16-connection MongoDB pool. The client, workers and single WiredTiger member share a host. Majority journaled writes here have no network replication delay. No claims about multi-node failover, optimal baseline queries or maximum capacity follow from this experiment.

## The reply that never arrived

Before measurement, each design runs one isolated fault drill. A worker commits a two-unit reservation and receives `SIGKILL` before writing the HTTP response. The client must see a reset. The parent reads MongoDB **before retrying**, starts a replacement worker, retries through a surviving worker and submits an overlapping rival to the replacement. The original owner must receive the same ticket, the rival must lose and the document must stay unchanged. The batched drill uses one request. MongoDB stays running.

A ticket is scoped to the current opening, court-day, request ID and exact range. There is no cross-opening deduplication. The two drills and one warm-up burst per design are excluded from the million measured attempts.

## Check the evidence

1. Download `booking-evidence-48993582663` from the [Actions run](https://github.com/Yash456k/NSK-Project-Public/actions/runs/48993582663) and extract the ZIP at the repository root. GitHub lists artifact expiry as March 12, 2027. The [summary](summary.json) and [interactive sample](replay.html) stay in Git.
2. On Node.js 22 run the following. Verification works offline with no MongoDB process or dependency install.

```sh
npm run lab:verify -- million/receipts.ndjson.gz
diff -u docs/lab/summary.json out/verified/summary.json
```

The SHA-256 of the compressed receipt file is `65c9f43ab68ca6e78bd7ca6eb6a03b3cc9e986ab882655d0d974f8775adf7552`. The [verifier](../../lab/verify.js) reads a header, two fault records, 2,000 burst records and a footer. Each burst contains request bodies, worker assignments, client times in microseconds, HTTP statuses and receipts, per-worker command counts and the complete final boards.

The [audit](../../lab/audit.js) regenerates requests from the seed. It rebuilds the boards from successful receipts, rejects overlapping owners and checks that every 409 cites a unit occupied by an acknowledged winner. It then compares the reconstructed inventory to every stored unit. A timeout, missing result, wrong owner, partial reservation or extra document fails the run. [Negative controls](../../tests/lab.test.js) deliberately introduce those inconsistencies. The checker establishes internal consistency of the recorded history, not a proof over all possible executions.

## Run it yourself

```sh
npm ci --ignore-scripts
npm test
npm run lab
npm run lab -- million
```

The first run downloads MongoDB. The servers bind to loopback and accept no external target. Each completed run writes `receipts.ndjson.gz`, `summary.json`, `scoreboard.svg` and `replay.html` under `out/smoke/` or `out/million/`. Open the HTML locally. Every square represents an actual response from the first measured burst of its workload and design. The table uses all four trials for the million profile.

Pushes and pull requests run the smoke profile. To repeat the full run in Actions, choose **Booking tests → Run workflow → million**. Results vary with hardware and scheduling. The assertions on ownership and response counts stay the same.
