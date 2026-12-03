/** Server-side SQL compiler. Identifiers must also belong to discovered metadata. */
export function postgresIdentifier(value: string) {
  if (!value || value.includes('\0') || Buffer.byteLength(value, 'utf8') > 63) throw new Error('Invalid PostgreSQL identifier');
  return '"' + value.replace(/"/g, '""') + '"';
}
export type PostgresTable = {schema: string; name: string; columns: readonly string[]; primaryKey: readonly string[]};
function column(table: PostgresTable, name: string) {
  if (!table.columns.includes(name)) throw new Error('Unknown PostgreSQL column');
  return postgresIdentifier(name);
}
export function postgresPage(table: PostgresTable, input: {limit?: number; offset?: number; filters?: Record<string, unknown>; order?: {column: string; descending?: boolean}[]}) {
  const limit = input.limit ?? 50, offset = input.offset ?? 0;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000 || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid page bounds');
  const values: unknown[] = [];
  const where = Object.entries(input.filters ?? {}).map(([key, value]) => {
    const name = column(table, key);
    if (value === null) return name + ' IS NULL';
    values.push(value); return name + ' = $' + values.length;
  });
  const order = [...(input.order ?? [])];
  for (const key of table.primaryKey) if (!order.some(item => item.column === key)) order.push({column: key});
  const sorting = order.map(item => column(table, item.column) + (item.descending ? ' DESC' : ' ASC'));
  values.push(limit, offset);
  return {text: `SELECT * FROM ${postgresIdentifier(table.schema)}.${postgresIdentifier(table.name)}${where.length ? ' WHERE ' + where.join(' AND ') : ''}${sorting.length ? ' ORDER BY ' + sorting.join(', ') : ''} LIMIT $${values.length - 1} OFFSET $${values.length}`, values};
}
export function postgresRowKey(table: PostgresTable, row: Record<string, unknown>): string {
  if (!table.primaryKey.length) throw new Error('Table has no primary key');
  const values = table.primaryKey.map(key => {
    column(table, key); const value = row[key];
    if ((typeof value !== 'string' && typeof value !== 'number') || (typeof value === 'number' && !Number.isSafeInteger(value))) throw new Error('Invalid row key');
    return value;
  });
  return Buffer.from(JSON.stringify(values)).toString('base64url');
}
