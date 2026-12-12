<div align="center">

<h1>Nashik Sports Klub</h1>

<p>I built the <a href="https://www.nashiksportsklub.com">booking system</a> for three sports venues in Nashik. Walk-ins and online checkouts compete for the same seven courts. Then I built a lab to see how those reservations could fail.</p>

**[▶ Watch 500 players race for one court](https://yash456k.github.io/NSK-Project-Public/)** · [Compare two designs](https://yash456k.github.io/NSK-Project-Public/race.html) · [Verify the recordings](docs/arena/README.md)

</div>

## One court, 500 players

[NSK Arena](https://yash456k.github.io/NSK-Project-Public/) starts with one recorded race. Each dot is a simulated player asking for the same hour. Drag the slider to see which request won, then try changing the start time of a second booking. All six scenes play in your browser without contacting the live app.

## What if the server saves a booking and dies before replying?

I killed an HTTP worker after MongoDB committed a batch of 64 decisions. All 64 connections reset. I advanced the test clock three minutes, let a new player take the expired slot, then retried the entire batch alongside 16 rivals. **All 64 retries returned their original receipts. The new booking stayed put.**

[Follow one hold through the crash](https://yash456k.github.io/NSK-Project-Public/#crash) or try another experiment.

- [Break the booking rule](https://yash456k.github.io/NSK-Project-Public/#collision). A deliberately flawed implementation passed the single-slot race. With staggered starts it accepted 97 offers where only 49 could fit. The checker caught the overlap in every trial.
- [Lose the refund reply](https://yash456k.github.io/NSK-Project-Public/#refund). I killed the booking API after a simulated provider accepted a refund. On restart, **one lookup recovered the result**. The API sent no second refund and the next player kept their slot.
- [Compare four strategies](https://yash456k.github.io/NSK-Project-Public/#traffic). At 50 offers/s, a fixed batching timer cost about 2 ms. At 4,000 offers/s, adaptive batching kept p95 below 7.1 ms in both three-second trials. See the dropped offers too.
- [Shrink the calendar](https://yash456k.github.io/NSK-Project-Public/#calendar). In an isolated test of the app backend with 10,000 synthetic past bookings, a proposed query change returned the same 48 visible slots with **99.5% less JSON**.

The [public lab](docs/arena/README.md) also replayed 100,000 hold, confirmation, cancellation, expiry and clock operations. The timing trials use a separate fixed-inventory model on a single GitHub runner. Production traffic and payment processing are outside the experiment.

## The last slot

<div align="center">

<a href="docs/lab/README.md"><img src="docs/lab/scoreboard.svg" width="100%" alt="One million synthetic HTTP attempts across two designs. 240,000 accepted reservations, zero double bookings. Batching cut MongoDB reservation commands by 82 percent in the overlapping workload."></a>

**[Explore the experiment](docs/lab/README.md)** · **[Play a burst](https://yash456k.github.io/NSK-Project-Public/race.html)** · **[Inspect the run](https://github.com/Yash456k/NSK-Project-Public/actions/runs/48993582663)**

</div>

I built a separate, runnable reservation engine to test one idea. Can three independent Node.js workers send fewer commands to MongoDB without ever promising the same court to two players?

Each worker starts a 2 ms timer for requests on the same court and day. It sends the group early if 64 offers arrive. Identical ranges share one decision inside the group. MongoDB applies each group in one atomic update. A player asking for two consecutive slots gets both or neither. Every rejection has to identify an occupied slot in the requested range.

In the **overlapping workload**, each design accepted 19,600 of 200,000 attempts. Batching used **82% fewer MongoDB reservation commands** and reduced p95 response time from 115.1 to **58.1 ms**. Most responses were conflicts, so I also measured successful reservations separately. Their p95 fell from 79.4 to **53.3 ms**. In a separate workload where every request fit, both designs accepted all 100,000 attempts apiece.

I also killed a worker after its write committed but before the client received a reply. Retrying through another worker recovered the original reservation. A competing request still lost. The [verifier](lab/audit.js) checks the receipts against MongoDB and has [tests that plant a double booking](tests/lab.test.js).

The million attempts ran in **2,000 bursts of 500** across two designs on one GitHub runner. This measures a synthetic inventory model over loopback HTTP. The live site uses a separate private backend. These numbers do not estimate production traffic or payment throughput.

```sh
# Node.js 22, no account or database credentials needed
npm ci --ignore-scripts
npm run lab             # 6,000 attempts and both worker failures
npm run lab -- million  # full paired experiment
```

Open `out/smoke/replay.html` or `out/million/replay.html` to replay the first burst of each workload. The [method and evidence](docs/lab/README.md) explain how to verify every response offline.

## The live product

Players book four pickleball courts, two cricket turfs and a padel court. The club handles online reservations, walk-ins, payments and staff access from the same app.

<a href="https://www.nashiksportsklub.com"><img src="docs/home.png" alt="The Nashik Sports Klub home page: &quot;Elevate Your Game Today.&quot; with buttons to book a court or explore features" width="100%"></a>

## Booking a court

Players sign in with their phone number, pick a venue and a court, and choose from a grid of open slots over the next few days. Taken slots are greyed out, and each open one shows its price. Selecting slots brings up the booking fee, which is paid online through Razorpay, and the rest is paid at the venue.

![Choosing a slot on Court 1 at NSK Pickleball: booked evening slots are greyed out, one open slot is selected, and a bar at the bottom shows the booking fee and a Checkout button](docs/booking.png)

## Running the club

Admins and staff each get a dashboard for their venue. The staff view lays out a whole week for each court, so a phone call or a walk-in can be booked in a couple of clicks. Admins also see every booking with the customer's contact details, recent customers, a past-week report, and revenue analytics, and they can change court prices and hours, give staff access, and block numbers that shouldn't be booking.

![The staff booking grid for one court: a week of dates across the top, hourly slots down the side, with booked slots greyed out between open ones](docs/staff.png)

The screenshots come from a local copy running on made-up customers, so no real bookings are shown.

## Two people, one slot

The hard part of a booking site is the last open slot. When a player checks out, the server opens a MongoDB transaction, checks that nothing overlaps the chosen slots, and places a hold on each one before creating the payment order. A hold lasts three minutes, and a scheduled Agenda job clears it if the payment never finishes. A unique index on court and start time also stops two holds on the same slot inside the database itself, and each player can only have one checkout in progress at a time.

An [older local checkout run](https://github.com/user-attachments/assets/c0bc6ed0-deea-42ec-bc57-882c974d7e65) had roughly 27 timeouts among 500 attempts. That uncertainty is why the newer checks compare client responses with the saved state. The workloads differ, so the two runs are not a speed comparison.

## Run the 500-player test

**Who owns the last slot when 500 players try to reserve it?** This repo includes a small, independent [MongoDB experiment](tests/inventory.test.js) you can run without the private app. Each round submits 500 insert attempts for one court and start time through a pool of up to 50 connections. A unique index allows one hold. The test reads the database back and checks that the saved player and hold ID match the winning response.

On Node.js 22, run the following from the repository root.

```sh
npm ci --ignore-scripts
npm test
```

The first run downloads MongoDB 7.0.24. Tests start a disposable, single-node replica set on loopback and remove it afterward. They use synthetic players, accept no target URL and need no payment credentials.

| Check | What must happen |
| --- | --- |
| Five rounds of 500 attempts | Each round has one acknowledged winner, 499 duplicate-slot conflicts and one matching record. A timeout or any other error fails the test. |
| Independent inventory | Two courts can sell the same hour. Back-to-back hours on one court can both sell. |
| Two-slot checkout | If the second slot is taken, the first is released and the existing owner keeps the second. |
| Three-minute hold | The hold still blocks a new player one millisecond before expiry and can be released at the deadline. |
| Retried confirmation | A second confirmation changes nothing. A late expiry cannot remove the confirmed slot. |
| Replacement booking | An old payment or timer cannot change the new player’s hold. |
| Confirmation and expiry together | In each of 20 races, one transition wins and the saved state agrees with it. |

[GitHub Actions](https://github.com/Yash456k/NSK-Project-Public/actions/workflows/inventory.yml) runs these seven checks, verifier tests and both small HTTP workloads on pushes and pull requests. The seven inventory tests focus on fixed slots. Arena adds variable-length requests and overlapping starts. All public tests use disposable local storage.

## Built with

| Part | Tools |
|---|---|
| Frontend | React 19, TypeScript, Vite, TanStack Router and Query, Redux Toolkit, Tailwind CSS 4, shadcn/ui |
| Backend | Node.js, Express 5, Mongoose, Agenda |
| Database | MongoDB |
| Payments and sign-in | Razorpay, phone verification through Phone.Email, JWTs in HttpOnly cookies |

## Contact

Yash Khambhatta, [yash456k@gmail.com](mailto:yash456k@gmail.com)
