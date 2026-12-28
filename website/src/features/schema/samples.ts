import type { SchemaTable } from '../query/schemaSlice';

/** What each table refers to, by the column that does. */
const shop: Record<string, { columns: string[]; refers?: Record<string, string> }> = {
  customers: { columns: ['email', 'name', 'joined_at'], refers: { referred_by: 'customers' } },
  orders: { columns: ['ordered_at', 'status', 'total'], refers: { customer_id: 'customers', shop_id: 'shops' } },
  order_items: { columns: ['quantity', 'price'], refers: { order_id: 'orders', product_id: 'products' } },
  products: { columns: ['title', 'price'] },
  shops: { columns: ['city', 'opened_on'] },
  settings: { columns: ['name', 'value'] },
};

/** A made-up shop's tables, for the design playground. */
export const sampleTables: SchemaTable[] = Object.entries(shop).map(([name, { columns, refers = {} }]) => ({
  id: name,
  schema: 'public',
  name,
  kind: 'table',
  comment: '',
  columns: ['id', ...Object.keys(refers), ...columns].map((column) => ({
    name: column,
    type: column === 'id' || column in refers ? 'integer' : 'text',
    nullable: false,
    primaryKey: column === 'id',
    comment: '',
  })),
  foreignKeys: Object.entries(refers).map(([column, target]) => ({
    name: `${name}_${column}`,
    columns: [column],
    target: { schema: 'public', name: target },
    targetColumns: ['id'],
  })),
}));
