# Specification

[Українською](SPEC.uk.md)

## 1. Who it is for

A company that wants to give its customers an account and a card, and to let them spend stablecoins in ordinary shops. The money
and the licence belong to partners: a bank, a card processor, a custodian of USDC. This service is the part in between. It
decides, keeps the books and shows everything to customers and staff.

## 2. People

| Role | Needs |
|---|---|
| Customer | Open an account in minutes, pay, see where the money is, stop the card at once, get a mistake fixed |
| Support | See in one place why a payment was refused |
| Compliance | Decide on people whose documents are unclear, freeze accounts, handle disputes |
| Finance | Know every evening that the books match the network and that customer money is complete |

## 3. Requirements

**Accounts**
- A1. Customers are 18 or older and live in a supported country.
- A2. An unclear identity check waits for a person. Until then the account cannot do anything.
- A3. Every customer has an IBAN and a USDC address. A deposit is booked once, however often the bank reports it.
- A4. A deposit for an unknown account is answered with an error, so that the bank knows nobody has taken the money.

**Card decisions**
- C1. Checks: card status and expiry, customer status, online, cash, abroad, gambling, limit per payment, limit per 24 hours,
  enough money. All are evaluated and stored, not only the first refusal.
- C2. One purchase uses one currency. In automatic mode it is EUR when enough, otherwise USDC when enough.
- C3. For USDC the rate is fixed when the card is used. The part of a charge that was on hold never uses a later rate.
- C4. The 24-hour limit counts a moving window. Cancelled and refused payments do not count.
- C5. The same message always gets the same answer.

**After the decision**
- C6. A shop may charge less, more, in parts, late, or without asking. All of it is booked, because the network charges the bank anyway.
- C7. When USDC does not cover the part above the hold, that part is taken in EUR, and the balance may become negative.
- C8. An unused hold comes back after 7 days, for hotels after 30.
- C9. A decision that the network made during an outage cannot be refused.
- C10. Refunds arrive in EUR.

**Transfers and conversion**
- T1. The customer sees the result of the name check before sending. Anything but a match needs a second confirmation.
- T2. Every request has an id chosen by the app. A repeated request returns the first result.
- T3. An attempt is saved before the instruction leaves. After silence the service asks the bank before sending again.
- T4. A conversion uses the rate on the screen. If the rate has moved, the customer sees the new one first.

**Disputes**
- D1. A completed card payment can be reported within 120 days, once.
- D2. After acceptance the customer gets the money at once. After a loss it is taken back, with a reason.

**End of day**
- E1. Compare every card payment with the file of the network: match, difference, missing here, missing there.
- E2. Pay the network, close the open USDC position at the market rate, and book what is left as income.
- E3. Move money so that the account for customer funds equals what customers can ask for. One customer's debt does not reduce what
  others are owed.
- E4. A missing payment is booked by finance from the network's file, never by typing an amount.

## 4. Accounts of the ledger

A positive balance is what the bank owes, a negative one is what it has. All accounts together are always zero in each currency.

| Account | Meaning |
|---|---|
| `customer:{id}:available`, `customer:{id}:held` | Free to spend, on hold |
| `transfers:outgoing` | Left the customer, not confirmed by the bank |
| `card:settlement` | Owed to the card network |
| `fx:position`, `income:fx` | Open position from conversions, and the income after it is closed |
| `disputes:receivable` | Claimed from the network |
| `bank:safeguarding`, `bank:operating`, `custody:usdc` | Where the money is |
| `equity` | Own funds of the company |

Example: 120.00 on hold at a pump, paid from USDC, 63.40 taken.

| Step | Entry |
|---|---|
| Hold | available −131.90 USDC, held +131.90 USDC |
| Charge | held −131.90, available +62.21, position +69.69 USDC; position −63.40, settlement +63.40 EUR |
| End of day | settlement −63.40, operating +63.40 EUR; position −69.69, custody +69.69 USDC; the rest is income |

## 5. Decisions

| Decision | Why |
|---|---|
| Lock the customer, then read | All events of one customer happen in one order. Simple to reason about, and different customers do not wait for each other |
| Messages carry a total, not a change | A repeated or late "new total is 220.00" is harmless. A repeated "add 110.00" is not |
| Balances are kept by a database trigger | They cannot drift from the entries, and a check stops a negative hold whatever the code does |
| Amounts are integers | 0.1 + 0.2 is not 0.3 in floating point |
| Refunds in EUR | The rate has moved since the purchase. Recalculating would give one side a gain nobody agreed to |
| No message broker | One database transaction covers the payment and its ledger entry. A queue would add a way to lose one of them |
| In-memory store with the same tests | The demo opens at once and needs no server, and the tests prove that both stores behave the same |

## 6. Not solved here

- The network's payment for a won dispute is not compared with a file.
- Expiry of cards and replacement of an expired card.
- Several cards or people on one account.
- Statements as PDF, tax reports, interest, fees other than the margin on conversion.
- Reports to a regulator.
