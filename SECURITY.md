# Security

## Report a problem

Please do not open a public issue. Use the [contact form](https://finchain-solutions.com/en/contact/) on our site.

## Who can do what

| Attacker has | Can | Cannot |
|---|---|---|
| Card number | Try to pay within the card's limits, until the customer freezes the card | See the balance, change limits |
| Customer's password | See the account, make the card stricter, convert between EUR and USDC | Send money, unfreeze the card or raise a limit without the PIN |
| Password and PIN | Send money from this account | Reach another customer |
| A support account | Read customers and payments, freeze a customer | Unfreeze, open an account, see the books, close the day |
| A compliance account | Decide on customers and disputes | Close the day, book a payment |
| A finance account | Close the day, book a payment that the network confirms | Change a customer's status, decide a dispute |
| A copy of an old partner message | Nothing: messages are signed, expire after 5 minutes and are booked once | |
| The application's database user | Read data and add ledger entries that add up to zero | Edit or delete the ledger or the log, if the user does not own the tables (see below) |

Card numbers never pass through this service. The processor issues the card and returns a token and the last four digits.

## Before production

- **Keep `SIMULATOR` off.** The simulator answers without a login and can create money. It exists only for demonstrations.
- Run behind HTTPS. Sessions use a bearer token kept in the browser tab; the server sends a strict Content Security Policy.
- Give the application a database user that does not own the tables. The owner runs `npm run setup`, and the application
  starts with `MIGRATE=off`. Otherwise the application could remove the triggers that protect the ledger.
- Limit requests per address on the reverse proxy, above all for `/api/login` and `/api/signup`.
- Add a second factor for staff, and for customers strong customer authentication that ties each approval to the amount and the payee.
- Keep the partner keys in a secret store and rotate them.
- Set up alerts for the log lines that start with `job`, for a day that closed with differences, and for negative balances.

## Known limits

- Five wrong PINs lock payments for 15 minutes. A stranger who knows the password can use this to annoy the customer.
- Sign-up tells whether an email is already registered.
- There is no monitoring of transactions for money laundering or fraud beyond the rules of the card. We have a separate
  project for that: [aml-transaction-monitor](https://github.com/finchain-solutions/aml-transaction-monitor).
