GRANT USAGE ON SCHEMA core TO gsql_api_owner;
GRANT SELECT ON core.tenant_roles, core.masking_keys, core.members, core.membership_fees,
                core.payments, core.events, core.event_registrations TO gsql_api_owner;

CREATE FUNCTION core.current_tenant() RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, core
AS $$ SELECT tenant_id FROM core.tenant_roles WHERE role_name = session_user $$;

CREATE FUNCTION core.hmac_sha256(key bytea, msg bytea) RETURNS bytea
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog
AS $$
  WITH k AS (SELECT CASE WHEN length(key) > 64 THEN sha256(key) ELSE key END AS k),
       pads AS (SELECT
         (SELECT string_agg(set_byte('\x00'::bytea, 0, CASE WHEN i < length(k.k) THEN get_byte(k.k, i) ELSE 0 END # 54), '' ORDER BY i)
            FROM generate_series(0, 63) AS i) AS ipad,
         (SELECT string_agg(set_byte('\x00'::bytea, 0, CASE WHEN i < length(k.k) THEN get_byte(k.k, i) ELSE 0 END # 92), '' ORDER BY i)
            FROM generate_series(0, 63) AS i) AS opad
       FROM k)
  SELECT sha256(opad || sha256(ipad || msg)) FROM pads
$$;

CREATE FUNCTION core.mask_email(email text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog
AS $$ SELECT CASE WHEN s.domain LIKE '%_._%' AND s.tld ~ '^[A-Za-z]{2,6}$'
                  THEN left(s.local, 1) || '***@' || left(s.domain, 1) || '***.' || s.tld
                  ELSE left(s.local, 1) || '***@***' END
        FROM (SELECT split_part(email, '@', 1) AS local, split_part(email, '@', 2) AS domain,
                     reverse(split_part(reverse(split_part(email, '@', 2)), '.', 1)) AS tld) AS s $$;

CREATE FUNCTION core.mask_phone(phone text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog
AS $$ SELECT CASE WHEN length(d.digits) < 7 THEN '******' ELSE '******' || right(d.digits, 3) END
        FROM (SELECT regexp_replace(phone, '[^0-9]', '', 'g') AS digits) AS d $$;

CREATE FUNCTION core.mask_iban(iban text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog
AS $$ SELECT CASE WHEN length(iban) < 15 THEN left(iban, 2) || '****'
                  ELSE left(iban, 2) || '****' || right(iban, 4) END $$;

ALTER FUNCTION core.current_tenant() OWNER TO gsql_api_owner;
ALTER FUNCTION core.hmac_sha256(bytea, bytea) OWNER TO gsql_api_owner;
ALTER FUNCTION core.mask_email(text) OWNER TO gsql_api_owner;
ALTER FUNCTION core.mask_phone(text) OWNER TO gsql_api_owner;
ALTER FUNCTION core.mask_iban(text) OWNER TO gsql_api_owner;
REVOKE EXECUTE ON FUNCTION core.current_tenant(), core.hmac_sha256(bytea, bytea), core.mask_email(text),
                           core.mask_phone(text), core.mask_iban(text) FROM PUBLIC;
