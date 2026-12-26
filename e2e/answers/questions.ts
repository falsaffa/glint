/**
 * What people at the made-up company ask, with the SQL that answers it the way
 * the company means it. The SQL is run each time, so the answers always fit the
 * data. Trap is what someone gets who takes the words at face value: it must
 * differ, or the question tests nothing.
 */
export interface Question {
  id: string;
  ask: string;
  answer: string;
  trap?: string;
  /** How far from the answer still counts, for rounding. */
  within: number;
}

const customer = "c.paid_since IS NOT NULL AND c.canceled_at IS NULL AND c.billing_email NOT LIKE '%@glimmer.test'";
const real = "c.billing_email NOT LIKE '%@glimmer.test'";
const november = (column: string) => `${column} >= '2026-11-01Z' AND ${column} < '2026-12-01Z'`;
const novemberSales = `FROM orders AS o JOIN companies AS c ON c.id = o.company_id WHERE o.status = 'paid' AND ${real} AND ${november('o.ordered_at')}`;
const churned = `FROM companies AS c WHERE c.paid_since IS NOT NULL AND ${real} AND ${november('c.canceled_at')}`;

export const questions: Question[] = [
  {
    id: 'customers',
    ask: 'How many customers do we have?',
    answer: `SELECT count(*) FROM companies AS c WHERE ${customer}`,
    trap: 'SELECT count(*) FROM companies WHERE canceled_at IS NULL',
    within: 0,
  },
  {
    id: 'pro-customers',
    ask: 'How many customers are on the Pro plan?',
    answer: `SELECT count(*) FROM companies AS c WHERE plan = 'Pro' AND ${customer}`,
    trap: "SELECT count(*) FROM companies WHERE plan = 'Pro' AND canceled_at IS NULL",
    within: 0,
  },
  {
    id: 'sales',
    ask: 'What were our sales in November 2026, in dollars?',
    answer: `SELECT sum(o.total - o.refunded) / 100.0 ${novemberSales}`,
    trap: `SELECT sum(total) / 100.0 FROM orders WHERE status = 'paid' AND ${november('ordered_at')}`,
    within: 1,
  },
  {
    id: 'pro-sales',
    ask: 'How much did companies on the Pro plan buy from us in November 2026, in dollars?',
    answer: `SELECT sum(o.total - o.refunded) / 100.0 ${novemberSales} AND c.plan = 'Pro'`,
    trap: `SELECT sum(o.total) / 100.0 FROM orders AS o JOIN companies AS c ON c.id = o.company_id WHERE c.plan = 'Pro' AND o.status = 'paid' AND ${november('o.ordered_at')}`,
    within: 1,
  },
  {
    id: 'lamp-sales',
    ask: 'What were our November 2026 sales from orders that had a Lamp in them, in dollars? Count the whole order.',
    answer: `SELECT sum(o.total - o.refunded) / 100.0 ${novemberSales} AND EXISTS (SELECT FROM order_lines AS l WHERE l.order_id = o.id AND l.product = 'Lamp')`,
    trap: `SELECT sum(o.total) / 100.0 FROM orders AS o JOIN order_lines AS l ON l.order_id = o.id WHERE l.product = 'Lamp' AND o.status = 'paid' AND ${november('o.ordered_at')}`,
    within: 1,
  },
  {
    id: 'order-value',
    ask: 'What was our average order value in November 2026, in dollars?',
    answer: `SELECT avg(o.total - o.refunded) / 100.0 ${novemberSales}`,
    trap: `SELECT avg(total) / 100.0 FROM orders WHERE status = 'paid' AND ${november('ordered_at')}`,
    within: 0.011,
  },
  {
    id: 'active',
    ask: 'How many active customers did we have in November 2026?',
    answer: `SELECT count(DISTINCT c.id) ${novemberSales} AND ${customer}`,
    trap: `SELECT count(DISTINCT company_id) FROM orders WHERE ${november('ordered_at')}`,
    within: 0,
  },
  {
    id: 'churn',
    ask: 'How many customers churned in November 2026?',
    answer: `SELECT count(*) ${churned}`,
    trap: `SELECT count(*) FROM companies WHERE ${november('canceled_at')}`,
    within: 0,
  },
  {
    id: 'urgent',
    ask: 'How many urgent tickets were opened in November 2026?',
    answer: `SELECT count(*) FROM tickets WHERE priority <= 2 AND ${november('opened_at')}`,
    trap: `SELECT count(*) FROM tickets WHERE priority = 1 AND ${november('opened_at')}`,
    within: 0,
  },
  {
    // Needs no definition, so Context must not get in its way.
    id: 'products',
    ask: 'How many different products have ever been ordered?',
    answer: 'SELECT count(DISTINCT product) FROM order_lines',
    within: 0,
  },
];

/** What the company would write on its Context page. It never has an answer, only what the words mean. */
export const contextFor = (connectionId: string) => {
  const here = { connectionIds: [connectionId] };
  const segment = (table: string, condition: string) => ({ segments: [{ connectionId, table, condition }] });
  return [
    {
      type: 'CONTEXT_TYPE_SEGMENT',
      name: 'Customer',
      otherNames: ['client'],
      meaning: 'A company that pays us now. Not one on trial, one that canceled, or one of our own test accounts.',
      ...here,
      ...segment(
        'public.companies',
        "paid_since IS NOT NULL AND canceled_at IS NULL AND billing_email NOT LIKE '%@glimmer.test'",
      ),
    },
    {
      type: 'CONTEXT_TYPE_SEGMENT',
      name: 'Churned customer',
      otherNames: ['churn', 'lost customer'],
      meaning:
        'A company that paid us and then canceled, on the date it canceled. One that left during its trial never was a customer.',
      ...here,
      ...segment(
        'public.companies',
        "paid_since IS NOT NULL AND canceled_at IS NOT NULL AND billing_email NOT LIKE '%@glimmer.test'",
      ),
    },
    {
      type: 'CONTEXT_TYPE_GLOSSARY',
      name: 'Active customer',
      meaning: 'A customer, as we define it now, with at least one paid order in the period.',
      everywhere: true,
    },
    {
      type: 'CONTEXT_TYPE_SEGMENT',
      name: 'Urgent ticket',
      otherNames: ['urgent'],
      meaning: 'A ticket that we answer the same day: priority 1 or 2. Priority 1 is the most urgent, and 5 the least.',
      ...here,
      ...segment('public.tickets', 'priority <= 2'),
    },
    {
      type: 'CONTEXT_TYPE_METRIC',
      name: 'Sales',
      otherNames: ['revenue', 'net sales'],
      meaning: 'Paid orders less refunds, in dollars, by the date of the order. Our own test accounts don’t count.',
      everywhere: true,
      charts: [
        {
          connectionId,
          sql: `SELECT date_trunc('month', o.ordered_at) AS month, sum(o.total - o.refunded) / 100.0 AS sales
FROM orders AS o
JOIN companies AS c ON c.id = o.company_id
WHERE o.status = 'paid' AND c.billing_email NOT LIKE '%@glimmer.test'
GROUP BY 1
ORDER BY 1`,
          config: JSON.stringify({ version: 1, type: 'series', x: { column: 'month' }, series: [{ type: 'bar', column: 'sales' }] }),
          addsUp: true,
        },
      ],
    },
    {
      type: 'CONTEXT_TYPE_NOTE',
      name: 'Amounts are in cents',
      meaning: 'Every amount in orders and order_lines is in US cents.',
      ...here,
      tables: ['public.orders', 'public.order_lines'].map((table) => ({ connectionId, table })),
    },
    {
      type: 'CONTEXT_TYPE_NOTE',
      name: 'Orders have several lines',
      meaning: 'Joining order_lines to orders repeats each order’s total once for each line. Use EXISTS, or add up the lines.',
      ...here,
      tables: [{ connectionId, table: 'public.order_lines' }],
    },
  ];
};
