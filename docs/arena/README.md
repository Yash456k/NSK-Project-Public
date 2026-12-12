# NSK Arena

[Play the recording](https://yash456k.github.io/NSK-Project-Public/) · [GitHub Actions run](https://github.com/Yash456k/NSK-Project-Public/actions/runs/48998747256) · [Run summary](summary.json) · [Raw records, 9.1 MiB](https://yash456k.github.io/NSK-Project-Public/records.ndjson.gz)

Start with [the race](https://yash456k.github.io/NSK-Project-Public/#race). Each dot represents one simulated player in the first batched single-slot burst of the [earlier paired experiment](../lab/README.md). Player numbers indicate dispatch order. The clock follows recorded send and response times in slow motion. The example court label and time of day are illustrative.

Then [move a booking by half an hour](https://yash456k.github.io/NSK-Project-Public/#collision) or [replay a lost reply](https://yash456k.github.io/NSK-Project-Public/#crash). In this separate test, the server saves a hold and the connection drops. By the time the customer tries again, someone else owns the court. Which answer should they get?

## A retry needs its own receipt

The [lease engine](../../arena/leases.js) saves the outcome of every operation, including refusals. Each synthetic court-day has 24 half-hour units, a logical clock, a revision and a log. The worker reads the document, applies an ordered batch in memory, then replaces it only if the revision still matches. If another worker won, it recomputes from the new version. Each receipt records the revision, position within that commit and outcome. A repeat of the same operation returns the original receipt. Changing the payload under the same ID fails.

The [crash drill](../../arena/lifecycle.js) collected 64 HTTP calls on one worker and forced them into one batch. The worker sent itself SIGKILL after MongoDB acknowledged the write, before responding. After restart the test advanced the clock to 180,000 ms and rebooked two units. All 64 retries matched the original receipts. All 16 new overlapping requests lost. The replacement remained intact. The replay shows commit order at illustrative speed. It is a single worker failure with the database still running.

A separate run exercised **1,000 boards × 100 operations**. The client placed barriers around the millisecond before expiry and the deadline itself. It also raced overlapping holds where either one or two winners fit, depending on order. [The checker](../../arena/lifecycle.js) reconstructs each half-hour from scratch, compares receipts to the resulting state and checks commit order against observed call intervals. The run recorded 30,212 holds, 3,019 confirmations, 1,000 late confirmations refused and 16,223 failed revision comparisons. All final boards matched. The remaining outcomes, including clock advances, are in [the summary](summary.json).

The clock is controlled by the harness. This test assumes unique client operation IDs per board and caps the log at 256 entries. Whole-document replacement and an embedded receipt log are practical here because the experiment is bounded. The repeated scenarios exercise concurrency and expiry boundaries. They do not model identity, payment settlement, indefinite retention or database failover.

## Show me a failure

The [intentionally broken worker](../../arena/worker.js) enforces uniqueness only on the court and starting unit. With 500 identical requests it admitted one winner. The checker accepted this in all three trials. With overlapping offers it admitted 97 reservations per trial even though at most 49 fit. In every trial the checker rejected two owners of the same unit. Both tests used real HTTP requests and MongoDB writes, with seeds 456, 457 and 458. The [auditor tests](../../tests/arena.test.js) also alter recorded outcomes, clocks, ownership, receipt order and shed requests to check that invalid histories fail.

## When does batching pay off?

The [traffic experiment](../../arena/load.js) uses fixed inventory during an opening. It has no expiry or payment work. Each group of 500 offers gets a fresh set of seven court-days. Half of each complete group targets one hour. The others compete for 48 overlapping windows. A partial group takes the first offers after shuffling.

Each worker uses a pool of 16 connections. **Direct** sends one conditional update pipeline per offer. **Filtered** sends a conditional update and reads after a miss to identify the blocking unit. **Fixed batch** groups requests on a worker for the same court-day using a 2 ms timer or a limit of 64. **Adaptive** skips that timer if the worker has no outstanding request on that court-day. Same-range compression in the two batching strategies relies on inventory only becoming occupied.

The client schedules arrivals independently of replies at 50, 250, 500, 1,000, 2,000 and 4,000 offers per second. It warms each mode, runs three seconds per mode at each rate, then reverses mode order for trial two. Seeds are 456 and 457. **187,200 offers** span all 48 trials. The 500-in-flight cap shed 7,017 offers, all on the filtered path at the highest rate.

| Strategy | 50/s p95, ms | 4,000/s p95, ms | 4,000/s replies/s | Dropped of 12,000 | DB commands at 4,000/s |
|---|---:|---:|---:|---:|---:|
| Direct | 4.64 / 4.32 | 22.51 / 8.34 | 3,998 / 3,998 | 0 / 0 | 12,000 / 12,000 |
| Filtered | 4.61 / 4.98 | Unavailable in both | 2,662 / 2,748 | 3,667 / 3,350 | 15,498 / 16,127 |
| Fixed batch | 6.31 / 6.21 | 7.75 / 7.36 | 3,995 / 3,994 | 0 / 0 | 7,749 / 7,769 |
| Adaptive | 4.18 / 4.20 | 7.03 / 6.14 | 3,998 / 3,998 | 0 / 0 | 9,631 / 9,877 |

Each pair shows trial one / trial two. Under light load the fixed timer added latency and saved zero commands. At the highest rate fixed batching used the fewest commands. Adaptive had the lowest observed p95 there. With two short trials and substantial variation in direct latency, the precise crossover needs more runs.

- Time starts at the scheduled send and ends after the HTTP response is parsed. The table uses nearest-rank p95 over all offers, with drops ranked after finite responses. A missing p95 means that rank fell among the drops. The summary also gives admitted p95, winner p95 and send-delay p95.
- Replies include expected conflicts. At the highest rate, adaptive logged **1,176 wins and 10,824 conflicts per trial**. Replies/s uses the longer of three seconds and the time to drain. A clean trial requires zero drops, send-delay p95 below 10 ms and replies/s at least 95% of the target.
- Commands count worker reservation reads and writes observed by the driver. Setup, snapshots and audit reads are outside those counters. Revision mismatches are retries in the lease experiment. The paced runs use no revision loop.
- The [recording revision](https://github.com/Yash456k/NSK-Project-Public/tree/b078a815bc4ce84d0ad5fe20fdddd2dafd329e2e) ran on one Ubuntu runner with four CPUs, Node 22.23.5, a separate client, three workers and one local MongoDB 7.0.24 replica set member. Journaled majority writes here have no network replication delay. All processes share CPU. These results cannot predict sustained production capacity.

## The refund reply never arrives

[Step through the refund](https://yash456k.github.io/NSK-Project-Public/#refund). A player paid for two hours, but one hold had already expired. The next player had that slot. How can the club return the payment without taking the slot back or sending money twice?

In an isolated test of the application, a simulated payment provider accepted the refund. The test stopped the API process before it received the answer. A fresh process connected to the same disposable database. Its scheduled check found the existing refund without a second payment notification. Even after a duplicate notification, the result was **one refund request, one lookup, one completed refund and one saved receipt**. The replacement hold stayed unchanged.

The scene illustrates these [aggregate results](refund.json) with fictional names and shortened timing. The application test uses a real HTTP server, a local database and a simulated provider. The public repository checks the summary used by the viewer. Repeating the server test requires the private application. This experiment does not measure live payment delivery or settlement times.

## Calendar measurement

A separate local test used the private application controller and a disposable database. A synthetic guest requested the calendar for a court with 10,000 historical bookings, 48 active entries, one cancellation and one later reservation outside the window. Limiting the query and returned fields preserved the 48 visible slots. JSON fell from 824,230 to 4,066 bytes. The local medians were 1,077.9 and 9.6 ms over ten alternating samples per path after warm-up, including serialization. Browser and network time are excluded. [Aggregate measurements](availability.json) are included for inspection. This test requires the private app and is separate from the public verifier. The change is under review.

## Reproduce the experiments

Use Node 22 in this repository. The first run downloads MongoDB if it is missing. The runner creates a disposable loopback replica set and accepts no remote target.

```sh
npm ci --ignore-scripts
npm test
npm run arena
npm run arena:verify
npm run arena -- full
npm run arena:verify -- out/arena-full
```

To check the archived run without starting a database, run the following from the repository root. The viewer reads the checked-in summary. The verifier reads the raw log too.

```sh
mkdir -p out/archive
cp docs/arena/summary.json out/archive/
curl -fLsS https://yash456k.github.io/NSK-Project-Public/records.ndjson.gz -o out/archive/records.ndjson.gz
echo '05d476a089384df84c8b16e3eaa4b3a91d90c342bfb495d27ceefc5a7fef2d9f  out/archive/records.ndjson.gz' | sha256sum -c -
npm run arena:verify -- out/archive --published
```

The [verifier](../../arena/verify.js) checks the workload schedule, replays recorded decisions, compares snapshots and rebuilds metrics from the HTTP observations. It checks all 500 control receipts, including responses after a planted overlap. It also checks that the clock advance followed the lost replies and that every retry and rival started after rebooking completed. The `--published` option compares the summary and [three events highlighted in the replay](rebooking.json) with the archived run.

Worker command counters and process signals are reported by the harness and checked for consistency. Replay cannot authenticate the machine or independently observe a process death. Warm-ups are excluded. The CI artifact also contains the original recording under `arena-full/` while GitHub retains it.

Run `npm run arena:build` after changing the [page template](../../arena/page.html), [styles](../../arena/page.css), [interactions](../../arena/page.js) or archived measurements. The generated [viewer](index.html) works offline. Its first scene extracts 500 observations from [the original burst replay](../lab/replay.html). The Arena archive covers the control, crash, lifecycle and paced tests. The calendar and refund scenes use separate application summaries. Neither is included in the public load-test recording.
