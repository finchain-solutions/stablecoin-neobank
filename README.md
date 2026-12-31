# Digital bank with a card that spends USDC

An account in euros and USDC, a card that takes whichever is enough, transfers, disputes, and the part customers never see:
card decisions, holds, a double-entry ledger, and an end of day where customer money is kept apart to the cent.

**[Open the live demo](https://finchain-solutions.github.io/stablecoin-neobank/)**. The whole bank runs in your browser tab:
shops on the left, the customer's phone in the middle, the back office on the right. No registration, no real money.

![Paying with the card, freezing it, cutting off the bank and closing the day](docs/demo.gif)

## Try this in the demo

1. **Buy a coffee.** The phone shows a hold. The bank shows every rule it checked and the ledger entry behind it.
2. **Fill up at the pump.** Euros are not enough for the 120.00 hold, so the card takes USDC at a rate fixed at that moment.
3. **Freeze the card and pay.** The refusal names the exact rule, for the customer and for support.
4. **Cut the bank off and buy a coffee.** The card network decides alone and tells the bank later. The bank has to accept it.
5. **Let the night pass.** The pump takes 63.40, and the rest of the hold comes back.
6. **Lose a message, then close the day.** The payment is missing in the books. The comparison with the network finds it.

## What is inside

| Part | What it does |
|---|---|
| Account | Sign-up with an identity check, IBAN and USDC address, history, CSV statement |
| Card | Issue, freeze, limits per payment and per 24 hours, switches for online, cash, abroad and gambling |
| Card payments | Hold, higher hold, cancellation, partial and late charges, tips, refunds, decisions made by the network |
| Transfers | SEPA through a partner bank, name check of the payee before sending, returns |
| Conversion | EUR ⇄ USDC at the rate the customer saw |
| Disputes | Report from the phone, money back while the bank argues, win or loss |
| Back office | Payments with reasons, customers, disputes, books, end of day, log. Three roles |

## The life of a card payment

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Declined: a rule refuses
    [*] --> Hold: approved
    Hold --> Hold: hotel adds a night
    Hold --> Taken: shop takes the money
    Hold --> Cancelled: shop cancels
    Hold --> Expired: 7 days, hotels 30
    Expired --> Taken: shop comes late
    Taken --> Refunded
    Taken --> Disputed
```

The happy path is the easy part. These cases are where card projects lose money, and each one has a test:

| What happens | What this code does |
|---|---|
| The network repeats a message | Same answer, booked once. A unique index in PostgreSQL decides, not a check in the code |
| Two purchases at the same moment | One waits for the other, so they cannot spend the same money |
| The cancellation arrives before the purchase | It is remembered, and the purchase is refused |
| The network approved while we were down | Booked even when the balance goes below zero: the shop has its approval |
| The shop takes more than the hold | Taken from the same balance if it is enough, otherwise the customer owes euros |
| The shop comes after the hold has ended | Paid, because the network will charge the bank anyway |
| The bank does not answer to a transfer | We ask what happened before sending again. No answer is not a refusal |
| A message is lost | Found at the end of the day and booked with one click |

## Rules the code does not break

- **Every entry adds up to zero, and nobody can edit it.** PostgreSQL triggers refuse anything else, even from the application.
- **Whole numbers only.** Cents and millionths of a USDC. Rounding never goes in a direction that creates money.
- **Customer money is kept apart.** The books show at any time what customers can ask for and what is kept for them. Closing the
  day makes the two equal.
- **Stricter at once, looser with a PIN.** Freezing a card needs no PIN. Unfreezing it or raising a limit does.
- **No card numbers.** The processor keeps them. This service sees a token and four digits.
- **Two roles for sensitive steps.** Compliance opens accounts and decides disputes, finance closes the day, support does neither.

## Run it yourself

```bash
export STAFF_PASSWORD='choose 12 characters or more'
docker compose up -d --build
docker compose exec app node src/server/setup.ts
```

Open http://localhost:8080. The back office accounts are `support@`, `compliance@` and `finance@bank.example`.

Without Docker you need Node.js 24 and PostgreSQL 15 or newer:

```bash
cp .env.example .env      # set DATABASE_URL, the two keys and STAFF_PASSWORD
npm ci && npm run build
npm run setup && npm start
```

With `SIMULATOR=off` the shops disappear, customers use `/` and staff use `/#/staff`.

## How it is built

TypeScript, PostgreSQL, [Hono](https://hono.dev), React. One application and one database, no message broker.

```mermaid
flowchart LR
    phone[Customer app] --> api
    office[Back office] --> api
    network[Card network or processor] -- signed messages --> api
    bank[Partner bank] -- signed messages --> api
    api[HTTP API] --> services[Services] --> db[(PostgreSQL: ledger, holds, log)]
    services --> partners[Interfaces of partners]
```

```
src/core       money, IBAN, name comparison, signatures
src/services   customers, cards, card messages, transfers, disputes, end of day
src/partners   interfaces of a bank, processor, network, identity check and rates; simulated versions
src/store      schema with its triggers, PostgreSQL store, in-memory store for the browser demo
src/server     HTTP server, jobs, settings
web            phone, back office, simulated shops
```

A real partner is one new file behind an interface of a few lines: [src/partners/types.ts](src/partners/types.ts).
Requirements and decisions: [docs/SPEC.md](docs/SPEC.md) ([українською](docs/SPEC.uk.md)).

## What was checked, and what was not

- 144 automated tests. CI runs them on an embedded PostgreSQL and again on a PostgreSQL 17 server, then starts the Docker
  image, opens an account, pays for a coffee and closes the day.
- 60 random stories mix purchases, charges, cancellations, repeats and outages in any order. After each one the ledger must add
  up to zero, holds must match open payments, and every balance must match the customer's history.
- **All partners are simulated.** There is no adapter for a real bank, processor or card network here, and nothing was certified
  by one. Message fields are simplified; response codes follow ISO 8583.
- **No real money has moved through this code, and there has been no independent security audit.**

Not included: push notifications, Apple Pay and Google Pay, 3-D Secure, plastic cards, interest, business accounts, sending
USDC to an outside wallet, transaction monitoring.

## Before real money

1. Holding customer money and issuing cards needs a licence, or a licensed partner who agrees in writing to your model.
2. Build the adapters against the partner's sandbox and pass their certification.
3. Add strong customer authentication and transaction monitoring, and order an independent security review.
   Start with [SECURITY.md](SECURITY.md).

## Building a card or a digital bank?

FinChain Solutions builds payment, fintech and Web3 products. We can connect your bank or card processor, put a ledger under an
existing product, or build the whole thing with you. [Tell us what you are building](https://finchain-solutions.com/en/contact/).

More from us: [payment-integration-audit](https://github.com/finchain-solutions/payment-integration-audit) tests a payment
integration in one command, [affiliate-payouts](https://github.com/finchain-solutions/affiliate-payouts) pays partners in USDC.

## Licence

[MIT](LICENSE). Tidemark, its customers and its shops are invented.
