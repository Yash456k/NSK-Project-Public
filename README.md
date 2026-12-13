<div align="center">

<a href="https://www.nashiksportsklub.com"><img src="docs/home.png" alt="The Nashik Sports Klub home page: &quot;Elevate Your Game Today.&quot; with buttons to book a court or explore features" width="100%"></a>

<h1>Nashik Sports Klub</h1>

<p>The booking site for a sports club in Nashik. Players book pickleball, cricket, and padel courts online, and the club's staff run walk-ins, courts, and customers from the same app.</p>

[![React](https://img.shields.io/badge/React-19-20232A?style=flat-square&logo=react)](#built-with)
[![Node.js](https://img.shields.io/badge/Node.js-339933?style=flat-square&logo=nodedotjs&logoColor=white)](#built-with)
[![Express](https://img.shields.io/badge/Express-5-000000?style=flat-square&logo=express&logoColor=white)](#built-with)
[![MongoDB](https://img.shields.io/badge/MongoDB-47A248?style=flat-square&logo=mongodb&logoColor=white)](#built-with)
[![Booking tests](https://github.com/Yash456k/NSK-Project-Public/actions/workflows/inventory.yml/badge.svg)](https://github.com/Yash456k/NSK-Project-Public/actions/workflows/inventory.yml)

**[Run the 500-player test](#run-the-500-player-test)** · [Read the tests](tests/inventory.test.js) · [See the original checkout test](#two-people-one-slot)

</div>

<br>

[nashiksportsklub.com](https://www.nashiksportsklub.com) is live and takes real bookings for the club's three venues: four pickleball courts, two cricket turfs, and a padel court. When 500 simulated users went for the same slot at once, exactly one booking went through ([how](#two-people-one-slot)). The code lives in a private repository because it runs a paying business, so this page shows what it does and how the interesting parts work.

## Booking a court

Players sign in with their phone number, pick a venue and a court, and choose from a grid of open slots over the next few days. Taken slots are greyed out, and each open one shows its price. Selecting slots brings up the booking fee, which is paid online through Razorpay, and the rest is paid at the venue.

![Choosing a slot on Court 1 at NSK Pickleball: booked evening slots are greyed out, one open slot is selected, and a bar at the bottom shows the booking fee and a Checkout button](docs/booking.png)

## Running the club

Admins and staff each get a dashboard for their venue. The staff view lays out a whole week for each court, so a phone call or a walk-in can be booked in a couple of clicks. Admins also see every booking with the customer's contact details, recent customers, a past-week report, and revenue analytics, and they can change court prices and hours, give staff access, and block numbers that shouldn't be booking.

![The staff booking grid for one court: a week of dates across the top, hourly slots down the side, with booked slots greyed out between open ones](docs/staff.png)

The screenshots come from a local copy running on made-up customers, so no real bookings are shown.

## Two people, one slot

The hard part of a booking site is the last open slot. When a player checks out, the server opens a MongoDB transaction, checks that nothing overlaps the chosen slots, and places a hold on each one before creating the payment order. A hold lasts three minutes, and a scheduled Agenda job clears it if the payment never finishes. A unique index on court and start time also stops two holds on the same slot inside the database itself, and each player can only have one checkout in progress at a time.

In an earlier local checkout test, 500 simulated players tried for the same slot. One booking went through, 472 requests returned `409 Conflict`, and about 27 timed out. A timeout leaves the client uncertain about the result. That’s why the public experiment below checks the saved record as well as the response.

<img width="1412" height="744" alt="Load test results: 500 concurrent booking attempts on one slot, with one success, 472 conflicts and about 27 timeouts" src="https://github.com/user-attachments/assets/c0bc6ed0-deea-42ec-bc57-882c974d7e65" />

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

[GitHub Actions](https://github.com/Yash456k/NSK-Project-Public/actions/workflows/inventory.yml) runs all seven checks on pushes and pull requests. The experiment measures fixed-slot inventory rules. It does not exercise the private HTTP routes, variable-length overlaps, the payment provider or production capacity.

## Built with

| Part | Tools |
|---|---|
| Frontend | React 19, TypeScript, Vite, TanStack Router and Query, Redux Toolkit, Tailwind CSS 4, shadcn/ui |
| Backend | Node.js, Express 5, Mongoose, Agenda |
| Database | MongoDB |
| Payments and sign-in | Razorpay, phone verification through Phone.Email, JWTs in HttpOnly cookies |

## Contact

Yash Khambhatta, [yash456k@gmail.com](mailto:yash456k@gmail.com)
