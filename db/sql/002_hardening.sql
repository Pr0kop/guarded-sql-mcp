REVOKE CREATE ON SCHEMA public FROM PUBLIC;
DO $$ BEGIN
  EXECUTE format('REVOKE TEMPORARY, CONNECT ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO gsql_agent', current_database());
  -- disposable compose/CI cluster only: the agent must not write in the cluster's other databases
  IF EXISTS (SELECT FROM pg_database WHERE datname = 'postgres') THEN REVOKE CONNECT ON DATABASE postgres FROM PUBLIC; END IF;
  IF EXISTS (SELECT FROM pg_database WHERE datname = 'template1') THEN REVOKE CONNECT ON DATABASE template1 FROM PUBLIC; END IF;
END $$;
DO $$ DECLARE f regprocedure; BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'pg_catalog'
             AND (p.proname LIKE 'pg\_%advisory\_%' OR p.proname LIKE 'lo\_%' OR p.proname IN ('loread', 'lowrite', 'pg_logical_emit_message', 'pg_export_snapshot', 'pg_notify'))
  LOOP EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f); END LOOP;
END $$;
