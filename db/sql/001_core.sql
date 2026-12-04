CREATE SCHEMA core AUTHORIZATION gsql_core_owner;
SET ROLE gsql_core_owner;
CREATE TABLE core.tenants (id integer PRIMARY KEY, name text NOT NULL UNIQUE, created_on date NOT NULL);
CREATE TABLE core.tenant_roles (role_name name PRIMARY KEY, tenant_id integer NOT NULL REFERENCES core.tenants (id));
CREATE TABLE core.masking_keys (name text PRIMARY KEY, key bytea NOT NULL CHECK (length(key) >= 32));
CREATE TABLE core.members (
  id bigint PRIMARY KEY, tenant_id integer NOT NULL REFERENCES core.tenants (id),
  first_name text NOT NULL, last_name text NOT NULL, email text NOT NULL, phone text NOT NULL,
  pesel char(11) NOT NULL UNIQUE, birth_date date NOT NULL, sex char(1) NOT NULL CHECK (sex IN ('F', 'M')),
  street_line text NOT NULL, postal_code text NOT NULL, city text NOT NULL, joined_on date NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'suspended', 'left')), notes text,
  UNIQUE (tenant_id, id));
CREATE TABLE core.membership_fees (
  id bigint PRIMARY KEY, tenant_id integer NOT NULL REFERENCES core.tenants (id), year integer NOT NULL,
  name text NOT NULL, amount_pln numeric(10, 2) NOT NULL, due_on date NOT NULL,
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, year));
CREATE TABLE core.payments (
  id bigint PRIMARY KEY, tenant_id integer NOT NULL, member_id bigint NOT NULL, fee_id bigint,
  amount_pln numeric(10, 2) NOT NULL, paid_on date NOT NULL,
  method text NOT NULL CHECK (method IN ('transfer', 'card', 'cash')),
  payer_iban text CHECK ((method = 'transfer') = (payer_iban IS NOT NULL)),
  FOREIGN KEY (tenant_id, member_id) REFERENCES core.members (tenant_id, id),
  FOREIGN KEY (tenant_id, fee_id) REFERENCES core.membership_fees (tenant_id, id));
CREATE TABLE core.events (
  id bigint PRIMARY KEY, tenant_id integer NOT NULL REFERENCES core.tenants (id), title text NOT NULL,
  description text NOT NULL, starts_at timestamptz NOT NULL, city text NOT NULL,
  capacity integer NOT NULL CHECK (capacity > 0), UNIQUE (tenant_id, id));
CREATE TABLE core.event_registrations (
  id bigint PRIMARY KEY, tenant_id integer NOT NULL, event_id bigint NOT NULL, member_id bigint NOT NULL,
  registered_at timestamptz NOT NULL, status text NOT NULL CHECK (status IN ('registered', 'attended', 'cancelled')),
  FOREIGN KEY (tenant_id, event_id) REFERENCES core.events (tenant_id, id),
  FOREIGN KEY (tenant_id, member_id) REFERENCES core.members (tenant_id, id), UNIQUE (event_id, member_id));
CREATE INDEX ON core.members (tenant_id);
CREATE INDEX ON core.membership_fees (tenant_id);
CREATE INDEX ON core.payments (tenant_id);
CREATE INDEX ON core.events (tenant_id);
CREATE INDEX ON core.event_registrations (tenant_id);
RESET ROLE;
