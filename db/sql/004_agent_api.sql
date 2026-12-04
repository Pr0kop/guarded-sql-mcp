CREATE SCHEMA agent_api AUTHORIZATION gsql_api_owner;
SET ROLE gsql_api_owner;
CREATE VIEW agent_api.members WITH (security_barrier = true) AS
SELECT m.id AS member_id,
       left(m.first_name, 1) || '***' AS first_name,
       left(m.last_name, 1) || '***' AS last_name,
       core.mask_email(m.email) AS email,
       encode(core.hmac_sha256(k.key, convert_to(lower(m.email), 'UTF8')), 'hex') AS email_hash,
       CASE WHEN m.phone IS NULL THEN NULL ELSE core.mask_phone(m.phone) END AS phone,
       extract(year FROM m.birth_date)::integer AS birth_year,
       m.sex::text AS sex, m.city, m.joined_on, m.status
FROM core.members m JOIN core.masking_keys k ON k.name = 'email'
WHERE m.tenant_id = core.current_tenant();
CREATE VIEW agent_api.membership_fees WITH (security_barrier = true) AS
SELECT f.id AS fee_id, f.year, f.name, f.amount_pln, f.due_on
FROM core.membership_fees f WHERE f.tenant_id = core.current_tenant();
CREATE VIEW agent_api.payments WITH (security_barrier = true) AS
SELECT p.id AS payment_id, p.member_id, p.fee_id, p.amount_pln, p.paid_on, p.method,
       CASE WHEN p.payer_iban IS NULL THEN NULL ELSE core.mask_iban(p.payer_iban) END AS payer_iban
FROM core.payments p WHERE p.tenant_id = core.current_tenant();
CREATE VIEW agent_api.events WITH (security_barrier = true) AS
SELECT e.id AS event_id, e.title, e.description, e.starts_at, e.city, e.capacity
FROM core.events e WHERE e.tenant_id = core.current_tenant();
CREATE VIEW agent_api.event_registrations WITH (security_barrier = true) AS
SELECT r.id AS registration_id, r.event_id, r.member_id, r.registered_at, r.status
FROM core.event_registrations r WHERE r.tenant_id = core.current_tenant();
RESET ROLE;
