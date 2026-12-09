# guarded-sql

Local MCP server (stdio, TypeScript, Node 22+) that lets an agent run read-only SQL over masked, tenant-isolated PostgreSQL 16 views. User docs: README.md. Security model: docs/threat-model.md.

## Commands

- `npm ci`
- `npm run db:up` starts the compose database; `npm run db:setup` creates the schema, roles and views (configuration table in README).
- `npm run typecheck`, `npm run lint`, `npm test`, `npm run eval`, `npm run check:dist`. Tests and the eval reseed the database, so never run them at the same time.
- `npm run build`: rebuilds `dist/`. The bundle is committed and CI fails when it is stale.

## Rules

- The database is the security boundary, the SQL gate only gives earlier and clearer errors. A change to roles, grants or views in `db/sql/` needs an eval case that fails without it.
- Personal values are masked inside the database. The server connects only as an agent role and never touches the `core` schema.
- A new refusal case in the eval pins its SQLSTATE, so a typo cannot pass as a refusal.
- The audit log never stores literal values from the SQL.
- When behaviour changes, update README and docs/threat-model.md in the same change. The residual risk lists in both must stay identical (`test/unit/docs.test.ts`).
- Keep comments to what the code cannot say.
