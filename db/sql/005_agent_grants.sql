-- Inside a view, EXECUTE is checked for the querying role but schema USAGE is not, so the agent gets no USAGE on core.
GRANT USAGE ON SCHEMA agent_api TO gsql_agent;
GRANT SELECT ON agent_api.members, agent_api.membership_fees, agent_api.payments,
                agent_api.events, agent_api.event_registrations TO gsql_agent;
GRANT EXECUTE ON FUNCTION core.current_tenant(), core.hmac_sha256(bytea, bytea), core.mask_email(text),
                          core.mask_phone(text), core.mask_iban(text) TO gsql_agent;
