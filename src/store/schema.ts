/** Written so that it can run again at every start. The rules that must never break are here, not only in the services. */
export const SCHEMA = `
create table if not exists customers (
  seq bigint generated always as identity, id uuid primary key, email text not null unique, password_hash text not null, pin_hash text not null,
  pin_failures int not null, pin_locked_until timestamptz, name text not null, birth_date text not null, country text not null,
  status text not null check (status in ('review','active','frozen','refused')), status_note text not null,
  iban text not null unique, usdc_address text not null unique, created_at timestamptz not null);
create table if not exists staff (
  seq bigint generated always as identity, id uuid primary key, email text not null unique, password_hash text not null, name text not null,
  role text not null check (role in ('support','compliance','finance')));
create table if not exists sessions (
  seq bigint generated always as identity, id text primary key, kind text not null, subject uuid not null, expires_at timestamptz not null);
create table if not exists cards (
  seq bigint generated always as identity, id uuid primary key, customer_id uuid not null references customers, token text not null unique, last4 text not null, expires text not null,
  status text not null check (status in ('active','frozen','lost')), funding text not null check (funding in ('EUR','USDC','auto')),
  payment_limit bigint not null check (payment_limit >= 0), daily_limit bigint not null check (daily_limit >= 0),
  online boolean not null, atm boolean not null, abroad boolean not null, gambling boolean not null, created_at timestamptz not null);
create index if not exists cards_customer on cards (customer_id);
create table if not exists operations (
  seq bigint generated always as identity, id uuid primary key, customer_id uuid not null references customers,
  type text not null check (type in ('card','refund','transfer','deposit','exchange','dispute')),
  status text not null check (status in ('pending','completed','declined','cancelled','returned')),
  title text not null, currency text not null check (currency in ('EUR','USDC')), amount bigint not null, eur bigint not null,
  note text not null, ref text not null, created_at timestamptz not null, updated_at timestamptz not null);
create index if not exists operations_customer on operations (customer_id, seq);
create table if not exists authorizations (
  seq bigint generated always as identity, id uuid primary key, network_id text not null unique, card_id uuid references cards, customer_id uuid references customers,
  operation_id uuid references operations, merchant text not null, mcc text not null, country text not null, channel text not null, merchant_amount text not null,
  status text not null check (status in ('declined','open','closed','reversed','expired')), code text not null, reason text not null, checks jsonb not null,
  stand_in boolean not null, amount bigint not null check (amount >= 0), held_eur bigint not null check (held_eur >= 0), cleared bigint not null check (cleared >= 0),
  source text not null check (source in ('EUR','USDC')), rate bigint, held bigint not null check (held >= 0),
  decision_ms int not null, created_at timestamptz not null, expires_at timestamptz not null,
  check (status = 'open' or (held = 0 and held_eur = 0)));
create index if not exists authorizations_card on authorizations (card_id, created_at);
create index if not exists authorizations_open on authorizations (status) where status = 'open';
create table if not exists clearings (
  seq bigint generated always as identity, id uuid primary key, network_id text not null unique, authorization_id uuid references authorizations, operation_id uuid references operations,
  customer_id uuid references customers, kind text not null check (kind in ('purchase','refund')), amount bigint not null check (amount > 0),
  source text not null, source_amount bigint not null, merchant text not null, settled boolean not null, created_at timestamptz not null);
create table if not exists deposits (
  seq bigint generated always as identity, id uuid primary key, external_id text not null unique, customer_id uuid not null references customers,
  currency text not null check (currency in ('EUR','USDC')), amount bigint not null check (amount > 0), sender text not null, created_at timestamptz not null);
create table if not exists transfers (
  seq bigint generated always as identity, id uuid primary key, customer_id uuid not null references customers, request_id text not null, operation_id uuid not null references operations,
  to_name text not null, to_iban text not null, amount bigint not null check (amount > 0), reference text not null, name_match text not null,
  status text not null check (status in ('sending','completed','returned','failed')), attempts int not null, next_try_at timestamptz not null, created_at timestamptz not null,
  unique (customer_id, request_id));
create table if not exists disputes (
  seq bigint generated always as identity, id uuid primary key, customer_id uuid not null references customers, operation_id uuid not null unique references operations,
  amount bigint not null check (amount > 0), reason text not null, text text not null, status text not null check (status in ('new','sent','won','lost')),
  note text not null, created_at timestamptz not null, updated_at timestamptz not null);
create table if not exists closes (seq bigint generated always as identity, id uuid primary key, at timestamptz not null, ok boolean not null, report jsonb not null);
create table if not exists audit (seq bigint generated always as identity, id uuid primary key, at timestamptz not null, actor text not null, action text not null, subject text not null, note text not null);

create table if not exists journal (seq bigint generated always as identity, id uuid primary key, at timestamptz not null, kind text not null, ref text not null, memo text not null);
create index if not exists journal_ref on journal (ref);
create table if not exists entries (
  journal_id uuid not null references journal, account text not null, currency text not null check (currency in ('EUR','USDC')), amount bigint not null check (amount <> 0));
create index if not exists entries_journal on entries (journal_id);
create table if not exists balances (account text not null, currency text not null, amount bigint not null, primary key (account, currency));

-- Money on hold can never be negative, whatever the code does. "Available" can: a merchant may clear more than was authorised.
do $$ begin
  alter table balances add constraint hold_not_negative check (account not like 'customer:%:held' or amount >= 0);
exception when duplicate_object then null; end $$;

create or replace function add_to_balance() returns trigger language plpgsql as $$ begin
  -- Two steps on purpose: "on conflict do update" would check the constraint against the change alone, not against the new balance.
  insert into balances values (new.account, new.currency, 0) on conflict (account, currency) do nothing;
  update balances set amount = amount + new.amount where account = new.account and currency = new.currency;
  return null;
end $$;
create or replace function entry_must_balance() returns trigger language plpgsql as $$ begin
  if exists (select 1 from entries where journal_id = new.journal_id group by currency having sum(amount) <> 0) then
    raise exception 'ledger entry % does not add up to zero', new.journal_id;
  end if;
  return null;
end $$;
create or replace function append_only() returns trigger language plpgsql as $$ begin
  raise exception '% is append-only', tg_table_name;
end $$;
create or replace trigger entries_balance after insert on entries for each row execute function add_to_balance();
drop trigger if exists entries_zero on entries;
create constraint trigger entries_zero after insert on entries deferrable initially deferred for each row execute function entry_must_balance();
create or replace trigger entries_fixed before update or delete or truncate on entries execute function append_only();
create or replace trigger journal_fixed before update or delete or truncate on journal execute function append_only();
create or replace trigger audit_fixed before update or delete or truncate on audit execute function append_only();
`
