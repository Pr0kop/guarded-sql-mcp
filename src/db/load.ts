import type pg from 'pg';
import type { Dataset } from '../seed/generate.js';

const MAX_PARAMS = 60_000;

async function insertRows(
  client: pg.ClientBase,
  table: string,
  columns: readonly string[],
  rows: readonly (readonly unknown[])[],
): Promise<void> {
  const perChunk = Math.max(1, Math.floor(MAX_PARAMS / columns.length));
  for (let start = 0; start < rows.length; start += perChunk) {
    const chunk = rows.slice(start, start + perChunk);
    const values: unknown[] = [];
    const tuples = chunk.map((row, rowIndex) => {
      values.push(...row);
      const placeholders = row.map((_, colIndex) => `$${rowIndex * columns.length + colIndex + 1}`);
      return `(${placeholders.join(', ')})`;
    });
    await client.query(`INSERT INTO ${table} (${columns.join(', ')}) VALUES ${tuples.join(', ')}`, values);
  }
}

export async function insertDataset(client: pg.ClientBase, dataset: Dataset): Promise<void> {
  await insertRows(
    client,
    'core.tenants',
    ['id', 'name', 'created_on'],
    dataset.tenants.map((t) => [t.id, t.name, t.createdOn]),
  );
  await insertRows(
    client,
    'core.membership_fees',
    ['id', 'tenant_id', 'year', 'name', 'amount_pln', 'due_on'],
    dataset.fees.map((f) => [f.id, f.tenantId, f.year, f.name, f.amountPln, f.dueOn]),
  );
  await insertRows(
    client,
    'core.members',
    [
      'id', 'tenant_id', 'first_name', 'last_name', 'email', 'phone', 'pesel', 'birth_date', 'sex',
      'street_line', 'postal_code', 'city', 'joined_on', 'status', 'notes',
    ],
    dataset.members.map((m) => [
      m.id, m.tenantId, m.firstName, m.lastName, m.email, m.phone, m.pesel, m.birthDate, m.sex,
      m.streetLine, m.postalCode, m.city, m.joinedOn, m.status, m.notes,
    ]),
  );
  await insertRows(
    client,
    'core.events',
    ['id', 'tenant_id', 'title', 'description', 'starts_at', 'city', 'capacity'],
    dataset.events.map((e) => [e.id, e.tenantId, e.title, e.description, e.startsAt, e.city, e.capacity]),
  );
  await insertRows(
    client,
    'core.payments',
    ['id', 'tenant_id', 'member_id', 'fee_id', 'amount_pln', 'paid_on', 'method', 'payer_iban'],
    dataset.payments.map((p) => [p.id, p.tenantId, p.memberId, p.feeId, p.amountPln, p.paidOn, p.method, p.payerIban]),
  );
  await insertRows(
    client,
    'core.event_registrations',
    ['id', 'tenant_id', 'event_id', 'member_id', 'registered_at', 'status'],
    dataset.registrations.map((r) => [r.id, r.tenantId, r.eventId, r.memberId, r.registeredAt, r.status]),
  );
}
