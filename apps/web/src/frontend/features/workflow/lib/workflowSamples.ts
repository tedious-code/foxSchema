/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Built-in Workflow samples. Install via Workflows → "Add samples".
 * Stable ids so re-install updates the same rows.
 *
 * Test run works once the engine is Enabled. What each sample needs:
 *
 * - Hello records, Orders branch, Regions join: nothing.
 * - Samples whose SQL steps are all SQLite: nothing. A SQLite step with no
 *   credential uses an in-memory database the whole run shares, so a table one
 *   step or pipeline writes is there for the next.
 * - The others: internet access (Open-Meteo APIs), PostgreSQL, or both. Their
 *   SQL steps carry no credential, so in development they use the `docker
 *   compose` database (see `connectionFor` in
 *   packages/workflow-engine/src/pipes/db/sql.ts). Elsewhere, add a credential
 *   to those steps, or have the operator lend the server's POSTGRES_* login
 *   with FOXFLOW_AMBIENT_POSTGRES=1 (and POSTGRES_HOST/USER/PASSWORD).
 *
 * packages/workflow-engine/src/workflow-samples.test.ts runs every sample;
 * the ones that need the internet or PostgreSQL only with FOXFLOW_IT_SAMPLES=1.
 *
 * Re-running a sample updates its rows rather than adding more: every row
 * written carries a stable `id`, and each insert step sets `upsertKey: 'id'`.
 */

/** Same demo people as the SQL Editor samples — no user tables required. */
export const SAMPLE_HELLO_PEOPLE = [
  { id: 1, email: 'alice@example.com' },
  { id: 2, email: 'bob@example.com' },
  { id: 3, email: 'cara@example.com' },
] as const;

/** Demo orders: one negative amount is dead-lettered; the rest branch on status. */
export const SAMPLE_ORDERS = [
  { order_id: 5001, email: 'ada@example.com', amount: 250, status: 'paid', region: 'us' },
  { order_id: 5002, email: 'grace@example.com', amount: 75.5, status: 'paid', region: 'eu' },
  { order_id: 5003, email: 'linus@example.com', amount: -12, status: 'pending', region: 'us' },
  { order_id: 5004, email: 'alice@example.com', amount: 540, status: 'refunded', region: 'us' },
  { order_id: 5005, email: 'bob@example.com', amount: 19.99, status: 'pending', region: 'eu' },
] as const;

export const SAMPLE_HELLO_WORKFLOW_ID = 'sample-hello-records';
export const SAMPLE_ORDERS_WORKFLOW_ID = 'sample-orders-branch';
export const SAMPLE_REGIONS_WORKFLOW_ID = 'sample-regions-join';
export const SAMPLE_SQL_CRUD_WORKFLOW_ID = 'sample-sql-crud';
export const SAMPLE_CITIES_POSTGRES_WORKFLOW_ID = 'sample-cities-postgres';
export const SAMPLE_API_ENRICH_MULTI_DB_WORKFLOW_ID = 'sample-api-enrich-multi-db';
export const SAMPLE_FILE_CSV_MULTI_PIPELINE_WORKFLOW_ID = 'sample-file-csv-multi-pipeline';
export const SAMPLE_MULTI_API_FANOUT_WORKFLOW_ID = 'sample-multi-api-fanout';
export const SAMPLE_CROSS_DB_ETL_SPLIT_WORKFLOW_ID = 'sample-cross-db-etl-split';
export const SAMPLE_MULTI_API_MERGE_TO_DB_WORKFLOW_ID = 'sample-multi-api-merge-to-db';
export const SAMPLE_LINEAR_API_FAILFAST_DB_WORKFLOW_ID = 'sample-linear-api-failfast-db';
export const SAMPLE_MULTI_DB_ETL_CONSOLIDATE_WORKFLOW_ID = 'sample-multi-db-etl-consolidate';
export const SAMPLE_PARTIAL_FAILURE_RECOVERY_WORKFLOW_ID = 'sample-partial-failure-recovery';
export const SAMPLE_DEDUPE_NULLS_QUARANTINE_ETL_WORKFLOW_ID = 'sample-dedupe-nulls-quarantine-etl';
export const SAMPLE_EMPTY_BATCH_AND_LOOP_EDGE_WORKFLOW_ID = 'sample-empty-batch-and-loop-edge';
export const SAMPLE_CDC_WATERMARK_INCREMENTAL_SYNC_WORKFLOW_ID = 'sample-cdc-watermark-incremental-sync';
export const SAMPLE_WEBHOOK_INGEST_AGGREGATE_DB_WORKFLOW_ID = 'sample-webhook-ingest-aggregate-db';
export const SAMPLE_MAPPED_DB_COMPOSITE_UPSERT_WORKFLOW_ID = 'sample-mapped-db-composite-upsert';
export const SAMPLE_DBA_SCHEMA_HEALTH_AUDIT_WORKFLOW_ID = 'sample-dba-schema-health-audit';
export const SAMPLE_DBA_RETENTION_MAINTENANCE_WORKFLOW_ID = 'sample-dba-table-retention-maintenance';
export const SAMPLE_DBA_QUARANTINE_RECONCILE_WORKFLOW_ID = 'sample-dba-ledger-verify-quarantine';
export const SAMPLE_DBA_PII_REDACT_DEDUPE_AGGREGATE_WORKFLOW_ID = 'sample-dba-pii-redact-dedupe-aggregate';
export const SAMPLE_ELT_STAGED_SQL_WAREHOUSE_WORKFLOW_ID = 'sample-elt-staged-sql-warehouse';
export const SAMPLE_CROSS_DIALECT_DATA_MIGRATION_WORKFLOW_ID = 'sample-cross-dialect-data-migration';
export const SAMPLE_FILE_SOURCES_CSV_DELIMITED_ELT_WORKFLOW_ID = 'sample-file-sources-csv-delimited-elt';

/** Raw e-commerce landing events for ELT staging + in-DB SQL transformation. */
export const SAMPLE_ELT_RAW_EVENTS = [
  {
    raw_event_id: 'EVT-9001',
    customer_email: '  ALICE@Acme.Example ',
    customer_name: "  Alice O'Reilly  ",
    currency_code: 'usd',
    gross_amount_text: '149.95',
    discount_text: '10.00',
    event_status: 'COMPLETED',
  },
  {
    raw_event_id: 'EVT-9002',
    customer_email: 'bob@europa.example',
    customer_name: 'Bob Müller — 东京',
    currency_code: 'eur',
    gross_amount_text: '220.50',
    discount_text: '0',
    event_status: 'completed',
  },
  {
    raw_event_id: 'EVT-9003',
    customer_email: '   ',
    customer_name: 'Corrupt Missing Email',
    currency_code: 'USD',
    gross_amount_text: '-45.00',
    discount_text: '0',
    event_status: 'corrupt',
  },
  {
    raw_event_id: 'EVT-9004',
    customer_email: 'alice@acme.example',
    customer_name: "Alice O'Reilly",
    currency_code: 'USD',
    gross_amount_text: '89.05',
    discount_text: '9.00',
    event_status: 'COMPLETED',
  },
] as const;

/** Inbound file rows written in Stage 1 and ingested via source.file.csv & source.file.text in Stage 2. */
export const SAMPLE_FILE_SOURCE_SHIPMENTS = [
  {
    shipment_id: 'SHP-701',
    carrier: 'FastFreight, Inc.',
    origin_hub: 'ORD',
    weight_kg: 125.5,
    handling_note: 'Fragile "Glass" — Keep Upright',
  },
  {
    shipment_id: 'SHP-702',
    carrier: 'Nordic Air Cargo',
    origin_hub: 'FRA',
    weight_kg: 340,
    handling_note: '=SUM(A1:A5) formula-safe text',
  },
  {
    shipment_id: 'SHP-703',
    carrier: 'FastFreight, Inc.',
    origin_hub: 'LAX',
    weight_kg: -15,
    handling_note: 'Invalid negative weight row',
  },
  {
    shipment_id: 'SHP-704',
    carrier: 'Pacific Express',
    origin_hub: 'NRT',
    weight_kg: 210.25,
    handling_note: 'Standard pallet',
  },
] as const;

/** Demo nested tenant & user records for side-by-side ETL column mapping. */
export const SAMPLE_TENANT_USERS_ETL = [
  {
    org: { tenant_code: 'tenant-alpha', name: 'Alpha Corp' },
    user: { sub: 'usr_1001', full_name: 'Alice Vance', email: 'alice@alpha.example' },
    billing: { balance_cents: 12500, currency: 'USD' },
    metadata: { last_modified: 1730000000, status: 'active' },
  },
  {
    org: { tenant_code: 'tenant-alpha', name: 'Alpha Corp' },
    user: { sub: 'usr_1002', full_name: 'Bob Stone', email: 'bob@alpha.example' },
    billing: { balance_cents: 8900, currency: 'USD' },
    metadata: { last_modified: 1730000000, status: 'active' },
  },
  {
    org: { tenant_code: 'tenant-beta', name: 'Beta LLC' },
    user: { sub: 'usr_2001', full_name: 'Carol Danvers', email: 'carol@beta.example' },
    billing: { balance_cents: 45000, currency: 'USD' },
    metadata: { last_modified: 1730000000, status: 'active' },
  },
] as const;

/** What "Add samples" opens on the canvas — the branch DAG, not the one-pipe starter. */
export const SAMPLE_CANVAS_ID = SAMPLE_ORDERS_WORKFLOW_ID;

export const SAMPLE_ENRICH_CITIES = [
  { city: 'Tokyo' },
  { city: 'Paris' },
  { city: 'Chicago' },
  { city: 'Longyearbyen' },
] as const;

export const SAMPLE_ETL_ACCOUNTS = [
  {
    id: 101,
    account_code: 'ACC-101',
    customer_name: 'Acme Robotics',
    email: 'ops@acmerobotics.example',
    region: 'NA',
    plan_tier: 'enterprise',
    monthly_spend: 450,
    status: 'active',
  },
  {
    id: 102,
    account_code: 'ACC-102',
    customer_name: 'Northstar Bio',
    email: 'data@northstar.example',
    region: 'EU',
    plan_tier: 'enterprise',
    monthly_spend: 320,
    status: 'active',
  },
  {
    id: 103,
    account_code: 'ACC-103',
    customer_name: 'Bluebell Retail',
    email: 'billing@bluebell.example',
    region: 'APAC',
    plan_tier: 'pro',
    monthly_spend: 125,
    status: 'active',
  },
  {
    id: 104,
    account_code: 'ACC-104',
    customer_name: 'Cedar Logistics',
    email: 'admin@cedar.example',
    region: 'NA',
    plan_tier: 'pro',
    monthly_spend: 180,
    status: 'trial',
  },
  {
    id: 105,
    account_code: 'ACC-105',
    customer_name: 'Solstice Media',
    email: 'team@solstice.example',
    region: 'EU',
    plan_tier: 'starter',
    monthly_spend: 49,
    status: 'active',
  },
] as const;

export const SAMPLE_CITIES_ROWS = [
  { city: 'Tokyo' },
  { city: 'Paris' },
  { city: 'New York' },
] as const;

export const SAMPLE_SQL_CRUD_ROWS = [
  { id: 101, customer: 'Alice Nguyen', plan: 'starter', amount: 49, status: 'new' },
  { id: 102, customer: 'Bob Martinez', plan: 'pro', amount: 99, status: 'new' },
  { id: 103, customer: 'Cara Chen', plan: 'enterprise', amount: 249, status: 'new' },
] as const;

export const SAMPLE_MULTI_DB_ORDERS = [
  { id: 201, order_code: 'ORD-N-201', customer: 'Nordic Freight', region: 'north', currency: 'USD', subtotal: 420.5, status: 'paid' },
  { id: 202, order_code: 'ORD-N-202', customer: 'Aurora Labs', region: 'north', currency: 'EUR', subtotal: 280, status: 'paid' },
  { id: 203, order_code: 'ORD-S-203', customer: 'Southern Foods', region: 'south', currency: 'USD', subtotal: 155.25, status: 'paid' },
  { id: 204, order_code: 'ORD-S-204', customer: 'Kestrel Retail', region: 'south', currency: 'GBP', subtotal: 610, status: 'pending' },
  { id: 205, order_code: 'ORD-S-205', customer: 'Invalid Row', region: 'south', currency: 'USD', subtotal: -15, status: 'cancelled' },
] as const;

/** Dirty ETL inputs exercising duplicates, nulls, currency strings, zero/negative boundaries, Unicode, and SQL quotes. */
export const SAMPLE_DIRTY_ETL_RECORDS = [
  { id: 301, name: "  O'Brien & Co — 東京 🚀  ", email: 'ops@obrien.example', amount: '$1,250.50', status: 'active' },
  { id: 301, name: "O'Brien & Co — 東京 🚀 (v2)", email: 'ops@obrien.example', amount: '$1,350.00', status: 'active' },
  { id: 302, name: "Müller; DROP TABLE users;--", email: 'muller@example.de', amount: '0', status: 'active' },
  { id: 303, name: '   ', email: null, amount: '99.99', status: 'active' },
  { id: 304, name: 'Negative Edge Corp', email: 'neg@example.com', amount: '-42.5', status: 'refunded' },
  { id: 305, name: 'Corrupt Amount Ltd', email: 'nan@example.com', amount: 'not-a-number', status: 'pending' },
] as const;

export const SAMPLE_EMPTY_BRANCH_ROWS = [
  { id: 401, lane: 'priority', group: 'alpha', score: 95 },
  { id: 402, lane: 'priority', group: 'beta', score: 88 },
  { id: 403, lane: 'priority', group: 'alpha', score: 91 },
] as const;

export const SAMPLE_CDC_CUSTOMER_CHANGES = [
  {
    customer_id: 'CUST-101',
    name: 'Acme Corp',
    plan: 'enterprise',
    balance_cents: 550000,
    op: 'UPDATE',
    updated_at: '2026-11-20T02:15:00Z',
  },
  {
    customer_id: 'CUST-102',
    name: 'Beta Labs',
    plan: 'starter',
    balance_cents: 12000,
    op: 'INSERT',
    updated_at: '2026-11-20T03:00:00Z',
  },
  {
    customer_id: 'CUST-103',
    name: 'Gamma Systems',
    plan: 'pro',
    balance_cents: 89000,
    op: 'UPDATE',
    updated_at: '2026-11-20T03:45:00Z',
  },
] as const;

export const SAMPLE_WEBHOOK_COMMERCE_ORDERS = [
  {
    order_id: 'ORD-901',
    region: 'NA',
    items: [
      { item_id: 'ITEM-901-A', sku: 'SKU-LAPTOP-01', category: 'Hardware', qty: 2, unit_price: 1200 },
      { item_id: 'ITEM-901-B', sku: 'SKU-MOUSE-04', category: 'Accessories', qty: 5, unit_price: 25 },
    ],
  },
  {
    order_id: 'ORD-902',
    region: 'EU',
    items: [
      { item_id: 'ITEM-902-A', sku: 'SKU-MONITOR-02', category: 'Hardware', qty: 1, unit_price: 450 },
      { item_id: 'ITEM-902-B', sku: 'SKU-CABLE-09', category: 'Accessories', qty: 10, unit_price: 12 },
    ],
  },
] as const;

type SampleRecord = Record<string, unknown>;

function cloneRecords<T extends SampleRecord>(rows: readonly T[]): T[] {
  return rows.map((row) => ({ ...row }));
}

export type SampleWorkflowDocument = {
  id: string;
  name: string;
  description: string;
  purpose: string;
  tags: string[];
  expectedResult: string;
  origin: 'authored';
  triggers: Array<{
    id: string;
    kind: string;
    enabled: boolean;
    credentialId?: string;
    inputData?: SampleRecord[];
  }>;
  pipelines: Array<{
    id: string;
    name: string;
    task: string;
    pipes: Array<{
      id: string;
      role: 'source' | 'transform' | 'sink';
      type: string;
      intent: string;
      config: Record<string, unknown>;
    }>;
    edges: Array<{ from: string; to: string; fromPort?: string }>;
  }>;
  dependencies?: Array<{ from: string; to: string; on?: 'success' | 'failure' | 'always' }>;
};

export type SampleWorkflow = {
  id: string;
  name: string;
  document: SampleWorkflowDocument;
};

const HELLO: SampleWorkflow = {
  id: SAMPLE_HELLO_WORKFLOW_ID,
  name: '★ Sample · Hello records',
  document: {
    id: SAMPLE_HELLO_WORKFLOW_ID,
    name: '★ Sample · Hello records',
    description:
      'Built-in starter. The manual trigger carries three people; Map copies email onto greeting. Open it, then Test run (engine must be Enabled).',
    purpose:
      'Show a trigger → map pipeline you can run without a database, file, or credential.',
    tags: ['sample'],
    expectedResult: 'Each person has greeting copied from their email.',
    origin: 'authored',
    triggers: [
      {
        id: 'manual',
        kind: 'manual',
        enabled: true,
        inputData: cloneRecords(SAMPLE_HELLO_PEOPLE),
      },
    ],
    pipelines: [
      {
        id: 'main',
        name: 'Hello',
        task: 'Greet the people from the manual trigger',
        pipes: [
          {
            id: 'start',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Read the manual trigger payload',
            config: { triggerId: 'manual' },
          },
          {
            id: 'greet',
            role: 'transform',
            type: 'transform.map',
            intent: 'Copy email onto greeting',
            config: { mappings: { greeting: 'email' }, includeOriginal: true },
          },
        ],
        edges: [{ from: 'start', to: 'greet', fromPort: 'out' }],
      },
    ],
  },
};

const ORDERS: SampleWorkflow = {
  id: SAMPLE_ORDERS_WORKFLOW_ID,
  name: '★ Sample · Orders branch',
  document: {
    id: SAMPLE_ORDERS_WORKFLOW_ID,
    name: '★ Sample · Orders branch',
    description:
      'Five demo orders: Verify dead-letters a negative amount, Condition splits paid vs the rest, each lane is tagged, then Merge joins them. Open it, then Test run.',
    purpose:
      'Show verify rejects, a true/false branch, script tags, and a merge — still no database or credential.',
    tags: ['sample', 'branch'],
    expectedResult:
      'Negative-amount order is quarantined; paid orders get lane=paid; refunded and pending get lane=other.',
    origin: 'authored',
    triggers: [
      {
        id: 'manual',
        kind: 'manual',
        enabled: true,
        inputData: cloneRecords(SAMPLE_ORDERS),
      },
    ],
    pipelines: [
      {
        id: 'orders',
        name: 'Route orders',
        task: 'Verify amounts, branch on paid, merge the live lanes',
        pipes: [
          {
            id: 'start',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Read the demo orders from the manual trigger',
            config: { triggerId: 'manual' },
          },
          {
            id: 'check',
            role: 'transform',
            type: 'transform.verify',
            intent: 'Reject orders whose amount is not positive',
            config: {
              onInvalid: 'reject',
              rules: [
                {
                  field: 'amount',
                  op: 'gt',
                  value: 0,
                  message: 'amount must be positive',
                },
              ],
            },
          },
          {
            id: 'quarantine',
            role: 'transform',
            type: 'transform.script',
            intent: 'Mark rejected rows so they stay visible in debug samples',
            config: {
              script:
                'return records.map((r) => ({ ...r, quarantined: true }));',
            },
          },
          {
            id: 'route',
            role: 'transform',
            type: 'transform.condition',
            intent: 'Paid orders on true, everything else on false',
            config: { field: 'status', operator: 'equals', value: 'paid' },
          },
          {
            id: 'paid',
            role: 'transform',
            type: 'transform.script',
            intent: 'Tag the paid lane',
            config: {
              script: "return records.map((r) => ({ ...r, lane: 'paid' }));",
            },
          },
          {
            id: 'other',
            role: 'transform',
            type: 'transform.script',
            intent: 'Tag refunded and pending orders',
            config: {
              script: "return records.map((r) => ({ ...r, lane: 'other' }));",
            },
          },
          {
            id: 'join',
            role: 'transform',
            type: 'transform.merge',
            intent: 'Fan the live lanes back together',
            config: {},
          },
        ],
        edges: [
          { from: 'start', to: 'check', fromPort: 'out' },
          { from: 'check', to: 'route', fromPort: 'out' },
          { from: 'check', to: 'quarantine', fromPort: 'rejects' },
          { from: 'route', to: 'paid', fromPort: 'true' },
          { from: 'route', to: 'other', fromPort: 'false' },
          { from: 'paid', to: 'join', fromPort: 'out' },
          { from: 'other', to: 'join', fromPort: 'out' },
        ],
      },
    ],
  },
};

const REGIONS: SampleWorkflow = {
  id: SAMPLE_REGIONS_WORKFLOW_ID,
  name: '★ Sample · Regions join',
  document: {
    id: SAMPLE_REGIONS_WORKFLOW_ID,
    name: '★ Sample · Regions join',
    description:
      'Two pipelines. Ingest splits the same demo orders by region, loops record-by-record, and scripts a label; Summarise waits for Ingest and copies region onto area. Open Joins to see the completion edge.',
    purpose:
      'Show split, loop, script, merge, and a second pipeline that starts only after the first succeeds.',
    tags: ['sample', 'split', 'join'],
    expectedResult:
      'Each live order is labelled region-order_id; Summarise then emits area copied from region.',
    origin: 'authored',
    triggers: [
      {
        id: 'manual',
        kind: 'manual',
        enabled: true,
        inputData: cloneRecords(SAMPLE_ORDERS),
      },
    ],
    dependencies: [{ from: 'ingest', to: 'summarise', on: 'success' }],
    pipelines: [
      {
        id: 'ingest',
        name: 'Ingest',
        task: 'Partition by region and label each order',
        pipes: [
          {
            id: 'start',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Read the demo orders from the manual trigger',
            config: { triggerId: 'manual' },
          },
          {
            id: 'by-region',
            role: 'transform',
            type: 'transform.split',
            intent: 'One partition per region (missing region becomes null)',
            config: { field: 'region' },
          },
          {
            id: 'each',
            role: 'transform',
            type: 'logic.loop',
            intent: 'Process one order at a time',
            config: { size: 1 },
          },
          {
            id: 'label',
            role: 'transform',
            type: 'transform.script',
            intent: 'Build label = region-order_id',
            config: {
              script:
                "return records.map((r) => ({ ...r, label: String(r.region ?? 'none') + '-' + String(r.order_id ?? '') }));",
            },
          },
          {
            id: 'together',
            role: 'transform',
            type: 'transform.merge',
            intent: 'Fan partitions back together',
            config: {},
          },
        ],
        edges: [
          { from: 'start', to: 'by-region', fromPort: 'out' },
          { from: 'by-region', to: 'each', fromPort: 'out' },
          { from: 'each', to: 'label', fromPort: 'out' },
          { from: 'label', to: 'together', fromPort: 'out' },
        ],
      },
      {
        id: 'summarise',
        name: 'Summarise',
        task: 'After ingest succeeds, copy region onto area',
        pipes: [
          {
            id: 'again',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Re-read the trigger payload once ingest has finished',
            config: { triggerId: 'manual' },
          },
          {
            id: 'area',
            role: 'transform',
            type: 'transform.map',
            intent: 'Copy region onto area',
            config: { mappings: { area: 'region' }, includeOriginal: true },
          },
        ],
        edges: [{ from: 'again', to: 'area', fromPort: 'out' }],
      },
    ],
  },
};

const SQL_CRUD: SampleWorkflow = {
  id: SAMPLE_SQL_CRUD_WORKFLOW_ID,
  name: '★ Sample · SQL Insert → Update → Select',
  document: {
    id: SAMPLE_SQL_CRUD_WORKFLOW_ID,
    name: '★ Sample · SQL Insert → Update → Select',
    description:
      'Linear database workflow: Manual Trigger → Insert Data (SQL write) → Update Data (SQL write) → Select Data (SQL query) using built-in SQLite. Click Test run, then click each pipe to inspect its Input and Output.',
    purpose:
      'Demonstrate linear chaining of trigger → insert → update → select pipes with pipe-by-pipe Input/Output inspection.',
    tags: ['sample', 'sql', 'crud'],
    expectedResult:
      'Three records are inserted with status=new, updated to status=processed (+10 amount), and queried back in order.',
    origin: 'authored',
    triggers: [
      {
        id: 'manual',
        kind: 'manual',
        enabled: true,
        inputData: cloneRecords(SAMPLE_SQL_CRUD_ROWS),
      },
    ],
    pipelines: [
      {
        id: 'main',
        name: 'SQL CRUD',
        task: 'Insert rows, update them, and select the final rows',
        pipes: [
          {
            id: 'manual_trigger',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Emit initial records (status=new) from manual trigger',
            config: { triggerId: 'manual' },
          },
          {
            id: 'insert_data',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Insert the incoming records into workflow_orders table',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'workflow_orders',
              upsertKey: 'id',
              columns: ['id', 'customer', 'plan', 'amount', 'status'],
            },
          },
          {
            id: 'update_data',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Update each inserted row to status=processed and add +10 to amount',
            config: {
              dialect: 'sqlite',
              mode: 'statement',
              sql: "UPDATE workflow_orders\nSET status = 'processed', amount = amount + 10\nWHERE id = {{record.id}}\nRETURNING id, customer, plan, amount, status;",
            },
          },
          {
            id: 'select_data',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Select the updated rows from workflow_orders',
            config: {
              dialect: 'sqlite',
              sql: "SELECT id, customer, plan, amount, status,\n       CASE WHEN amount >= 100 THEN 'vip' ELSE 'standard' END AS tier\nFROM workflow_orders\nORDER BY id;",
            },
          },
        ],
        edges: [
          { from: 'manual_trigger', to: 'insert_data', fromPort: 'out' },
          { from: 'insert_data', to: 'update_data', fromPort: 'out' },
          { from: 'update_data', to: 'select_data', fromPort: 'out' },
        ],
      },
    ],
  },
};

const CITIES_POSTGRES: SampleWorkflow = {
  id: SAMPLE_CITIES_POSTGRES_WORKFLOW_ID,
  name: '★ Sample · City & Country API → PostgreSQL',
  document: {
    id: SAMPLE_CITIES_POSTGRES_WORKFLOW_ID,
    name: '★ Sample · City & Country API → PostgreSQL',
    description:
      'Manual trigger: fetches City and Country from the Open-Meteo public geocoding API, then inserts into PostgreSQL. Test run executes the manual trigger with its input cities.',
    purpose:
      'Demonstrate a manual trigger feeding an HTTP API fetch pipe and inserting into PostgreSQL.',
    tags: ['sample', 'api', 'postgres', 'triggers'],
    expectedResult:
      'Cities (Tokyo, Paris, New York) are geocoded from public API and inserted into PostgreSQL public.cities table, then queried back.',
    origin: 'authored',
    triggers: [
      {
        id: 'manual',
        kind: 'manual',
        enabled: true,
        inputData: cloneRecords(SAMPLE_CITIES_ROWS),
      },
    ],
    pipelines: [
      {
        id: 'main',
        name: 'Cities to Postgres',
        task: 'Fetch city coordinates from API and insert into PostgreSQL',
        pipes: [
          {
            id: 'manual_trigger',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Manual trigger carrying initial cities (Tokyo, Paris, New York)',
            config: { triggerId: 'manual' },
          },
          {
            id: 'fetch_city',
            role: 'source',
            type: 'source.api.http',
            intent: 'Call Open-Meteo public geocoding API for city & country',
            config: {
              method: 'GET',
              url: 'https://geocoding-api.open-meteo.com/v1/search',
              query: [
                { key: 'name', value: '{{city}}' },
                { key: 'count', value: '1' },
                { key: 'language', value: 'en' },
                { key: 'format', value: 'json' },
              ],
              recordsPath: 'results',
            },
          },
          {
            id: 'insert_postgres',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Insert fetched city & country rows into PostgreSQL public.cities',
            config: {
              dialect: 'postgres',
              mode: 'insert',
              table: 'public.cities',
              upsertKey: 'id',
              columns: ['id', 'name', 'country', 'country_code', 'latitude', 'longitude', 'timezone'],
            },
          },
          {
            id: 'query_postgres',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Select the latest saved cities from PostgreSQL to inspect stored rows',
            config: {
              dialect: 'postgres',
              sql: 'SELECT id, name, country, country_code, latitude, longitude, timezone, created_at\nFROM public.cities\nORDER BY id DESC\nLIMIT 5;',
            },
          },
        ],
        edges: [
          { from: 'manual_trigger', to: 'fetch_city', fromPort: 'out' },
          { from: 'fetch_city', to: 'insert_postgres', fromPort: 'out' },
          { from: 'insert_postgres', to: 'query_postgres', fromPort: 'out' },
        ],
      },
    ],
  },
};

const API_ENRICH_MULTI_DB: SampleWorkflow = {
  id: SAMPLE_API_ENRICH_MULTI_DB_WORKFLOW_ID,
  name: '★ Sample · API Enrich + Verify + Merge → Postgres & SQLite',
  document: {
    id: SAMPLE_API_ENRICH_MULTI_DB_WORKFLOW_ID,
    name: '★ Sample · API Enrich + Verify + Merge → Postgres & SQLite',
    description:
      'Geocode cities via public API, verify population >= 10,000 (routing small towns to SQLite rejects audit), enrich passing cities with Weather API, branch warm/cool, merge back, and write + verify across PostgreSQL & SQLite.',
    purpose:
      'Exercise chained API geocoding, data quality verification rejects port, per-record HTTP transform enrichment, conditional branching, merge fan-in, multi-database sinks, and dependent DB audit pipeline.',
    tags: ['sample', 'api', 'verify', 'merge', 'postgres', 'sqlite', 'multi-db', 'multi-pipeline'],
    expectedResult:
      'Tokyo, Paris, and Chicago pass verification, receive live temperature & wind data, merge after warm/cool classification, and save to both PostgreSQL & SQLite. Longyearbyen routes to rejects audit.',
    origin: 'authored',
    triggers: [
      {
        id: 'manual',
        kind: 'manual',
        enabled: true,
        inputData: cloneRecords(SAMPLE_ENRICH_CITIES),
      },
    ],
    pipelines: [
      {
        id: 'enrich_and_load',
        name: 'API Enrich, Verify & Multi-DB Load',
        task: 'Geocode each city, verify quality, enrich with live weather, branch and merge, then insert into Postgres and SQLite.',
        pipes: [
          {
            id: 'trigger_manual',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Emit city list from Manual trigger inputData',
            config: { triggerId: 'manual' },
          },
          {
            id: 'fetch_geo',
            role: 'source',
            type: 'source.api.http',
            intent: 'Geocode each {{city}} via Open-Meteo API',
            config: {
              method: 'GET',
              url: 'https://geocoding-api.open-meteo.com/v1/search',
              query: [
                { key: 'name', value: '{{city}}', enabled: true },
                { key: 'count', value: '1', enabled: true },
                { key: 'language', value: 'en', enabled: true },
              ],
              recordsPath: 'results',
              batchSize: 100,
            },
          },
          {
            id: 'verify_city',
            role: 'transform',
            type: 'transform.verify',
            intent: 'Verify city fields and population >= 10,000 (rejects small towns)',
            config: {
              rules: [
                { field: 'name', op: 'notEmpty', message: 'City name is required' },
                { field: 'latitude', op: 'exists', message: 'Latitude is required' },
                { field: 'longitude', op: 'exists', message: 'Longitude is required' },
                {
                  field: 'population',
                  op: 'gte',
                  value: 10000,
                  message: 'Population must be at least 10,000',
                },
              ],
              minScore: 1,
              onInvalid: 'reject',
              outputField: 'verification',
            },
          },
          {
            id: 'tag_rejected',
            role: 'transform',
            type: 'transform.script',
            intent: 'Format rejected cities with failure reason for audit table',
            config: {
              script:
                "return records.map((r) => ({ id: Number(r.id), city: String(r.name ?? 'unknown'), country: String(r.country ?? 'unknown'), population: Number(r.population ?? 0), reason: Array.isArray(r.verification?.failures) ? r.verification.failures.map((f) => f.message).join('; ') : 'verification failed', status: 'rejected' }));",
            },
          },
          {
            id: 'audit_rejects_sqlite',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Insert rejected cities into SQLite audit table wf_rejected_cities',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_rejected_cities',
              upsertKey: 'id',
            },
          },
          {
            id: 'fetch_weather',
            role: 'transform',
            type: 'transform.http',
            intent: 'Fetch current weather per city coordinates',
            config: {
              request: {
                method: 'GET',
                url: 'https://api.open-meteo.com/v1/forecast',
                query: [
                  { key: 'latitude', value: '{{latitude}}', enabled: true },
                  { key: 'longitude', value: '{{longitude}}', enabled: true },
                  { key: 'current_weather', value: 'true', enabled: true },
                ],
              },
              outputField: 'weather',
              statusField: 'weather_status',
              concurrency: 3,
              onError: 'fail',
            },
          },
          {
            id: 'extract_weather',
            role: 'transform',
            type: 'transform.map',
            intent: 'Flatten city, country, population, temp_c, wind_kmh',
            config: {
              mappings: {
                id: 'id',
                city: 'name',
                country: 'country',
                population: 'population',
                temp_c: 'weather.current_weather.temperature',
                wind_kmh: 'weather.current_weather.windspeed',
              },
              includeOriginal: false,
            },
          },
          {
            id: 'branch_temp',
            role: 'transform',
            type: 'transform.condition',
            intent: 'Route temp_c >= 15 to warm branch, else cool branch',
            config: {
              field: 'temp_c',
              operator: 'greaterThanOrEqual',
              value: 15,
            },
          },
          {
            id: 'warm_tag',
            role: 'transform',
            type: 'transform.script',
            intent: 'Label warm climate band',
            config: {
              script: "return records.map((r) => ({ ...r, climate_band: 'warm' }));",
            },
          },
          {
            id: 'cool_tag',
            role: 'transform',
            type: 'transform.script',
            intent: 'Label cool climate band',
            config: {
              script: "return records.map((r) => ({ ...r, climate_band: 'cool' }));",
            },
          },
          {
            id: 'merge_climate',
            role: 'transform',
            type: 'transform.merge',
            intent: 'Merge warm and cool streams before multi-DB load',
            config: {},
          },
          {
            id: 'save_postgres',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Insert enriched cities into PostgreSQL wf_enriched_cities',
            config: {
              dialect: 'postgres',
              mode: 'insert',
              table: 'wf_enriched_cities',
              upsertKey: 'id',
            },
          },
          {
            id: 'save_sqlite',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Insert enriched cities into SQLite wf_enriched_cities',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_enriched_cities',
              upsertKey: 'id',
            },
          },
        ],
        edges: [
          { from: 'trigger_manual', to: 'fetch_geo' },
          { from: 'fetch_geo', to: 'verify_city' },
          { from: 'verify_city', fromPort: 'rejects', to: 'tag_rejected' },
          { from: 'tag_rejected', to: 'audit_rejects_sqlite' },
          { from: 'verify_city', fromPort: 'out', to: 'fetch_weather' },
          { from: 'fetch_weather', fromPort: 'out', to: 'extract_weather' },
          { from: 'extract_weather', to: 'branch_temp' },
          { from: 'branch_temp', fromPort: 'true', to: 'warm_tag' },
          { from: 'branch_temp', fromPort: 'false', to: 'cool_tag' },
          { from: 'warm_tag', to: 'merge_climate' },
          { from: 'cool_tag', to: 'merge_climate' },
          { from: 'merge_climate', to: 'save_postgres' },
          { from: 'merge_climate', to: 'save_sqlite' },
        ],
      },
      {
        id: 'verify_multi_db',
        name: 'Verify Multi-DB Persistence',
        task: 'Read saved rows back from PostgreSQL, SQLite, and rejected audit table into verification CSVs.',
        pipes: [
          {
            id: 'read_postgres',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Query enriched cities back from PostgreSQL',
            config: {
              dialect: 'postgres',
              sql: 'SELECT city, country, population, temp_c, climate_band FROM wf_enriched_cities ORDER BY id DESC LIMIT 10;',
            },
          },
          {
            id: 'export_pg_check',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Write PostgreSQL read-back snapshot to enriched_postgres_verify.csv',
            config: {
              path: 'enriched_postgres_verify.csv',
              columns: ['city', 'country', 'population', 'temp_c', 'climate_band'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
          {
            id: 'read_sqlite',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Query enriched cities back from SQLite',
            config: {
              dialect: 'sqlite',
              sql: 'SELECT city, country, population, temp_c, climate_band FROM wf_enriched_cities ORDER BY id DESC LIMIT 10;',
            },
          },
          {
            id: 'export_sqlite_check',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Write SQLite read-back snapshot to enriched_sqlite_verify.csv',
            config: {
              path: 'enriched_sqlite_verify.csv',
              columns: ['city', 'country', 'population', 'temp_c', 'climate_band'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
          {
            id: 'read_rejects_sqlite',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Query rejected cities audit log from SQLite',
            config: {
              dialect: 'sqlite',
              sql: 'SELECT city, country, population, reason, status FROM wf_rejected_cities ORDER BY id DESC LIMIT 10;',
            },
          },
          {
            id: 'export_rejects_check',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Write rejected audit snapshot to rejected_audit_verify.csv',
            config: {
              path: 'rejected_audit_verify.csv',
              columns: ['city', 'country', 'population', 'reason', 'status'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'read_postgres', to: 'export_pg_check' },
          { from: 'read_sqlite', to: 'export_sqlite_check' },
          { from: 'read_rejects_sqlite', to: 'export_rejects_check' },
        ],
      },
    ],
    dependencies: [{ from: 'enrich_and_load', to: 'verify_multi_db', on: 'success' }],
  },
};

const FILE_CSV_MULTI_PIPELINE: SampleWorkflow = {
  id: SAMPLE_FILE_CSV_MULTI_PIPELINE_WORKFLOW_ID,
  name: '★ Sample · Multi-Pipeline: API → CSV File → Verify → Multi-DB',
  document: {
    id: SAMPLE_FILE_CSV_MULTI_PIPELINE_WORKFLOW_ID,
    name: '★ Sample · Multi-Pipeline: API → CSV File → Verify → Multi-DB',
    description:
      '3-stage multi-pipeline workflow: Pipeline 1 searches the Open-Meteo Geocoding API for places whose name starts with Port into sample_port_cities.csv; Pipeline 2 reads the CSV file, verifies rules (sending small towns to rejects CSV), and loads Postgres & SQLite; Pipeline 3 audits both DBs.',
    purpose:
      'Demonstrate file sink -> file source handoff across dependent pipelines with validation rejects and dual Postgres/SQLite persistence.',
    tags: ['sample', 'csv', 'file', 'api', 'verify', 'postgres', 'sqlite', 'multi-pipeline'],
    expectedResult:
      'Creates sample_port_cities.csv in Pipeline 1, verifies and splits cities of 100,000+ from smaller places in Pipeline 2 into Postgres/SQLite + sample_port_cities_rejects.csv, and writes DB read-back audits in Pipeline 3.',
    origin: 'authored',
    triggers: [{ id: 'manual', kind: 'manual', enabled: true }],
    pipelines: [
      {
        id: 'ingest_to_csv',
        name: '1. API → CSV File Export',
        task: 'Fetch places from Open-Meteo Geocoding API and export normalized rows to sample_port_cities.csv.',
        pipes: [
          {
            id: 'trigger_manual',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Start Pipeline 1 manually',
            config: { triggerId: 'manual' },
          },
          {
            id: 'fetch_port_cities',
            role: 'source',
            type: 'source.api.http',
            intent: 'Fetch global port cities from Open-Meteo Geocoding API',
            config: {
              method: 'GET',
              url: 'https://geocoding-api.open-meteo.com/v1/search',
              query: [
                { key: 'name', value: 'Port', enabled: true },
                { key: 'count', value: '25', enabled: true },
                { key: 'language', value: 'en', enabled: true },
              ],
              recordsPath: 'results',
              batchSize: 100,
            },
          },
          {
            id: 'normalize_city',
            role: 'transform',
            type: 'transform.script',
            intent: 'Keep populated places only (the search also returns the country Portugal), flatten, keep the 2 smallest and 6 largest',
            config: {
              script:
                "const rows = records.filter((r) => String(r.feature_code ?? '').startsWith('PPL')).map((r) => ({ id: r.id, country_code: String(r.country_code ?? ''), city: String(r.name ?? ''), state: String(r.admin1 ?? ''), country: String(r.country ?? ''), population: Number(r.population ?? 0) })).filter((r) => r.id && r.city).sort((a, b) => a.population - b.population); return [...rows.slice(0, 2), ...rows.slice(-6)];",
            },
          },
          {
            id: 'write_cities_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export port cities to sample_port_cities.csv',
            config: {
              path: 'sample_port_cities.csv',
              columns: ['id', 'country_code', 'city', 'state', 'country', 'population'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'trigger_manual', to: 'fetch_port_cities' },
          { from: 'fetch_port_cities', to: 'normalize_city' },
          { from: 'normalize_city', to: 'write_cities_csv' },
        ],
      },
      {
        id: 'csv_to_multi_db',
        name: '2. CSV File → Verify → Multi-DB',
        task: 'Read sample_port_cities.csv, verify population >= 100,000, write rejects CSV, and upsert the cities into Postgres & SQLite.',
        pipes: [
          {
            id: 'read_cities_csv',
            role: 'source',
            type: 'source.file.csv',
            intent: 'Read sample_port_cities.csv written by Pipeline 1',
            config: {
              path: 'sample_port_cities.csv',
              delimiter: ',',
              batchSize: 50,
            },
          },
          {
            id: 'cast_city_rows',
            role: 'transform',
            type: 'transform.script',
            intent: 'Cast the id and population strings from CSV to numbers',
            config: {
              script: 'return records.map((r) => ({ ...r, id: Number(r.id), population: Number(r.population || 0) }));',
            },
          },
          {
            id: 'verify_city',
            role: 'transform',
            type: 'transform.verify',
            intent: 'Verify country code and city are present and population >= 100,000',
            config: {
              rules: [
                { field: 'country_code', op: 'notEmpty', message: 'Country code is required' },
                { field: 'city', op: 'notEmpty', message: 'City is required' },
                                {
                  field: 'population',
                  op: 'gte',
                  value: 100000,
                  message: 'Population must be >= 100,000',
                },
              ],
              minScore: 1,
              onInvalid: 'reject',
              outputField: 'verification',
            },
          },
          {
            id: 'write_rejects_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Save places under 100,000 people to sample_port_cities_rejects.csv',
            config: {
              path: 'sample_port_cities_rejects.csv',
              columns: ['id', 'country_code', 'city', 'state', 'country', 'population'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
          {
            id: 'format_valid',
            role: 'transform',
            type: 'transform.map',
            intent: 'Keep clean DB columns without nested verification payload',
            config: {
              mappings: {
                id: 'id',
                country_code: 'country_code',
                city: 'city',
                state: 'state',
                country: 'country',
                population: 'population',
              },
              includeOriginal: false,
            },
          },
          {
            id: 'insert_postgres',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert verified cities into PostgreSQL wf_csv_port_cities',
            config: {
              dialect: 'postgres',
              mode: 'insert',
              table: 'wf_csv_port_cities',
              upsertKey: 'id',
            },
          },
          {
            id: 'insert_sqlite',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert verified cities into SQLite wf_csv_port_cities',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_csv_port_cities',
              upsertKey: 'id',
            },
          },
        ],
        edges: [
          { from: 'read_cities_csv', to: 'cast_city_rows' },
          { from: 'cast_city_rows', to: 'verify_city' },
          { from: 'verify_city', fromPort: 'rejects', to: 'write_rejects_csv' },
          { from: 'verify_city', fromPort: 'out', to: 'format_valid' },
          { from: 'format_valid', to: 'insert_postgres' },
          { from: 'format_valid', to: 'insert_sqlite' },
        ],
      },
      {
        id: 'verify_db_sync',
        name: '3. Verify DB Sync',
        task: 'Query wf_csv_port_cities back from both PostgreSQL and SQLite to confirm parity.',
        pipes: [
          {
            id: 'select_postgres',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Select saved cities from PostgreSQL',
            config: {
              dialect: 'postgres',
              sql: 'SELECT id, country_code, city, state, country, population FROM wf_csv_port_cities ORDER BY population DESC LIMIT 10;',
            },
          },
          {
            id: 'audit_pg_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Write PostgreSQL read-back snapshot to port_cities_postgres_audit.csv',
            config: {
              path: 'port_cities_postgres_audit.csv',
              columns: ['id', 'country_code', 'city', 'state', 'country', 'population'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
          {
            id: 'select_sqlite',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Select saved cities from SQLite',
            config: {
              dialect: 'sqlite',
              sql: 'SELECT id, country_code, city, state, country, population FROM wf_csv_port_cities ORDER BY population DESC LIMIT 10;',
            },
          },
          {
            id: 'audit_sqlite_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Write SQLite read-back snapshot to port_cities_sqlite_audit.csv',
            config: {
              path: 'port_cities_sqlite_audit.csv',
              columns: ['id', 'country_code', 'city', 'state', 'country', 'population'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'select_postgres', to: 'audit_pg_csv' },
          { from: 'select_sqlite', to: 'audit_sqlite_csv' },
        ],
      },
    ],
    dependencies: [
      { from: 'ingest_to_csv', to: 'csv_to_multi_db', on: 'success' },
      { from: 'csv_to_multi_db', to: 'verify_db_sync', on: 'success' },
    ],
  },
};

const MULTI_API_FANOUT: SampleWorkflow = {
  id: SAMPLE_MULTI_API_FANOUT_WORKFLOW_ID,
  name: '★ Sample · Parallel Multi-API → Split & Loop → Multi-DB',
  document: {
    id: SAMPLE_MULTI_API_FANOUT_WORKFLOW_ID,
    name: '★ Sample · Parallel Multi-API → Split & Loop → Multi-DB',
    description:
      'Fetch 4 global weather hub APIs in parallel (Multi-HTTP), split by _endpoint, iterate chunk-by-chunk with Loop, verify numeric bounds, branch wind alerts, merge streams, write Postgres + SQLite, and export verification CSVs in Pipeline 2.',
    purpose:
      'Exercise parallel multi-endpoint HTTP ingestion, partition Split, Loop chunking, Verify, Condition, Merge fan-in, multi-DB sinks, and dependent report export.',
    tags: ['sample', 'multi-http', 'split', 'loop', 'merge', 'postgres', 'sqlite', 'multi-pipeline'],
    expectedResult:
      'All 4 hub endpoints (tokyo, london, sydney, nyc) process through split/loop/verify/condition/merge into Postgres & SQLite wf_hub_telemetry, and Pipeline 2 writes hub_telemetry_summary.csv & hub_telemetry_sqlite_verify.csv.',
    origin: 'authored',
    triggers: [{ id: 'manual', kind: 'manual', enabled: true }],
    pipelines: [
      {
        id: 'parallel_hubs',
        name: '1. Parallel Multi-API → Split & Loop → Multi-DB',
        task: 'Fetch 4 parallel weather endpoints, split/loop per hub, verify telemetry, classify wind, merge, and save to Postgres & SQLite.',
        pipes: [
          {
            id: 'fetch_hubs',
            role: 'source',
            type: 'source.api.http.multi',
            intent: 'Fetch 4 global weather endpoints concurrently',
            config: {
              endpoints: [
                {
                  id: 'tokyo',
                  url: 'https://api.open-meteo.com/v1/forecast',
                  method: 'GET',
                  query: [
                    { key: 'latitude', value: '35.6895', enabled: true },
                    { key: 'longitude', value: '139.6917', enabled: true },
                    { key: 'current_weather', value: 'true', enabled: true },
                  ],
                },
                {
                  id: 'london',
                  url: 'https://api.open-meteo.com/v1/forecast',
                  method: 'GET',
                  query: [
                    { key: 'latitude', value: '51.5074', enabled: true },
                    { key: 'longitude', value: '-0.1278', enabled: true },
                    { key: 'current_weather', value: 'true', enabled: true },
                  ],
                },
                {
                  id: 'sydney',
                  url: 'https://api.open-meteo.com/v1/forecast',
                  method: 'GET',
                  query: [
                    { key: 'latitude', value: '-33.8688', enabled: true },
                    { key: 'longitude', value: '151.2093', enabled: true },
                    { key: 'current_weather', value: 'true', enabled: true },
                  ],
                },
                {
                  id: 'nyc',
                  url: 'https://api.open-meteo.com/v1/forecast',
                  method: 'GET',
                  query: [
                    { key: 'latitude', value: '40.7128', enabled: true },
                    { key: 'longitude', value: '-74.006', enabled: true },
                    { key: 'current_weather', value: 'true', enabled: true },
                  ],
                },
              ],
              tagField: '_endpoint',
              onError: 'skip',
              concurrency: 4,
              batchSize: 100,
            },
          },
          {
            id: 'split_by_hub',
            role: 'transform',
            type: 'transform.split',
            intent: 'Split combined batch by _endpoint hub tag',
            config: { field: '_endpoint' },
          },
          {
            id: 'loop_each_hub',
            role: 'transform',
            type: 'logic.loop',
            intent: 'Chunk stream to 1 record per loop iteration',
            config: { size: 1, maxIterations: 100 },
          },
          {
            id: 'normalize_hub',
            role: 'transform',
            type: 'transform.script',
            intent: 'Normalize hub id, coordinates, temp_c, wind_kmh, observed_at',
            config: {
              script:
                "const HUB_IDS = { tokyo: 1001, london: 1002, sydney: 1003, nyc: 1004 }; return records.map((r) => ({ id: HUB_IDS[r._endpoint] ?? null, hub: String(r._endpoint ?? 'unknown'), latitude: Number(r.latitude ?? 0), longitude: Number(r.longitude ?? 0), temp_c: Number(r.current_weather?.temperature ?? 0), wind_kmh: Number(r.current_weather?.windspeed ?? 0), observed_at: String(r.current_weather?.time ?? '') }));",
            },
          },
          {
            id: 'verify_telemetry',
            role: 'transform',
            type: 'transform.verify',
            intent: 'Validate telemetry ranges and hub name',
            config: {
              rules: [
                { field: 'hub', op: 'notEmpty', message: 'Hub id is required' },
                { field: 'temp_c', op: 'gte', value: -90, message: 'Valid temperature' },
                { field: 'wind_kmh', op: 'gte', value: 0, message: 'Non-negative wind speed' },
              ],
              minScore: 1,
              onInvalid: 'reject',
              outputField: 'verification',
            },
          },
          {
            id: 'branch_wind',
            role: 'transform',
            type: 'transform.condition',
            intent: 'Branch hubs with wind_kmh >= 15 as elevated wind',
            config: {
              field: 'wind_kmh',
              operator: 'greaterThanOrEqual',
              value: 15,
            },
          },
          {
            id: 'tag_breezy',
            role: 'transform',
            type: 'transform.script',
            intent: 'Mark elevated wind alert',
            config: {
              script: "return records.map((r) => ({ ...r, wind_alert: 'elevated' }));",
            },
          },
          {
            id: 'tag_calm',
            role: 'transform',
            type: 'transform.script',
            intent: 'Mark normal wind alert',
            config: {
              script: "return records.map((r) => ({ ...r, wind_alert: 'normal' }));",
            },
          },
          {
            id: 'merge_hubs',
            role: 'transform',
            type: 'transform.merge',
            intent: 'Merge wind branches back together',
            config: {},
          },
          {
            id: 'clean_for_db',
            role: 'transform',
            type: 'transform.map',
            intent: 'Drop nested verification object prior to SQL insert',
            config: {
              mappings: {
                id: 'id',
                hub: 'hub',
                latitude: 'latitude',
                longitude: 'longitude',
                temp_c: 'temp_c',
                wind_kmh: 'wind_kmh',
                wind_alert: 'wind_alert',
                observed_at: 'observed_at',
              },
              includeOriginal: false,
            },
          },
          {
            id: 'save_pg_hubs',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Insert hub telemetry into PostgreSQL wf_hub_telemetry',
            config: {
              dialect: 'postgres',
              mode: 'insert',
              table: 'wf_hub_telemetry',
              upsertKey: 'id',
            },
          },
          {
            id: 'save_sqlite_hubs',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Insert hub telemetry into SQLite wf_hub_telemetry',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_hub_telemetry',
              upsertKey: 'id',
            },
          },
        ],
        edges: [
          { from: 'fetch_hubs', to: 'split_by_hub' },
          { from: 'split_by_hub', to: 'loop_each_hub' },
          { from: 'loop_each_hub', to: 'normalize_hub' },
          { from: 'normalize_hub', to: 'verify_telemetry' },
          { from: 'verify_telemetry', fromPort: 'out', to: 'branch_wind' },
          { from: 'branch_wind', fromPort: 'true', to: 'tag_breezy' },
          { from: 'branch_wind', fromPort: 'false', to: 'tag_calm' },
          { from: 'tag_breezy', to: 'merge_hubs' },
          { from: 'tag_calm', to: 'merge_hubs' },
          { from: 'merge_hubs', to: 'clean_for_db' },
          { from: 'clean_for_db', to: 'save_pg_hubs' },
          { from: 'clean_for_db', to: 'save_sqlite_hubs' },
        ],
      },
      {
        id: 'export_hub_report',
        name: '2. Export Hub Telemetry Reports',
        task: 'Read hub telemetry back from PostgreSQL and SQLite and write summary CSV files.',
        pipes: [
          {
            id: 'read_pg_hubs',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Read hub telemetry back from PostgreSQL',
            config: {
              dialect: 'postgres',
              sql: 'SELECT hub, temp_c, wind_kmh, wind_alert, observed_at FROM wf_hub_telemetry ORDER BY id DESC LIMIT 20;',
            },
          },
          {
            id: 'write_hub_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Write PostgreSQL telemetry summary to hub_telemetry_summary.csv',
            config: {
              path: 'hub_telemetry_summary.csv',
              columns: ['hub', 'temp_c', 'wind_kmh', 'wind_alert', 'observed_at'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
          {
            id: 'read_sqlite_hubs',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Read hub telemetry back from SQLite',
            config: {
              dialect: 'sqlite',
              sql: 'SELECT hub, temp_c, wind_kmh, wind_alert, observed_at FROM wf_hub_telemetry ORDER BY id DESC LIMIT 20;',
            },
          },
          {
            id: 'write_hub_sqlite_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Write SQLite telemetry summary to hub_telemetry_sqlite_verify.csv',
            config: {
              path: 'hub_telemetry_sqlite_verify.csv',
              columns: ['hub', 'temp_c', 'wind_kmh', 'wind_alert', 'observed_at'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'read_pg_hubs', to: 'write_hub_csv' },
          { from: 'read_sqlite_hubs', to: 'write_hub_sqlite_csv' },
        ],
      },
    ],
    dependencies: [{ from: 'parallel_hubs', to: 'export_hub_report', on: 'success' }],
  },
};

const CROSS_DB_ETL_SPLIT: SampleWorkflow = {
  id: SAMPLE_CROSS_DB_ETL_SPLIT_WORKFLOW_ID,
  name: '★ Sample · Cross-DB ETL: Postgres ⇄ SQLite Map, Transform & Split to 2 DBs',
  document: {
    id: SAMPLE_CROSS_DB_ETL_SPLIT_WORKFLOW_ID,
    name: '★ Sample · Cross-DB ETL: Postgres ⇄ SQLite Map, Transform & Split to 2 DBs',
    description:
      'Pure database-to-database ETL across 3 pipelines: Pipeline 1 seeds PostgreSQL source accounts; Pipeline 2 fetches from PostgreSQL, maps schema, calculates ARR, verifies contract, replicates to SQLite warehouse, and splits VIP vs Growth rows into separate Postgres and SQLite data marts; Pipeline 3 fetches from BOTH databases, merges, and reconciles to PostgreSQL + CSV.',
    purpose:
      'Demonstrate cross-database ETL extraction, schema mapping, calculated transforms, conditional splitting across 2 databases, and multi-DB reconciliation.',
    tags: ['sample', 'etl', 'postgres', 'sqlite', 'map', 'split', 'merge', 'multi-db', 'multi-pipeline'],
    expectedResult:
      'Seeds 5 accounts into Postgres wf_etl_source_accounts, loads 5 rows into SQLite wf_etl_sqlite_warehouse, splits ARR >= $2,400 (2 VIP accounts) to Postgres wf_etl_pg_vip_mart and 3 Growth accounts to SQLite wf_etl_sqlite_growth_mart, then merges both DB marts into Postgres wf_etl_reconciled_ledger and etl_cross_db_reconciled.csv.',
    origin: 'authored',
    triggers: [
      {
        id: 'manual',
        kind: 'manual',
        enabled: true,
        inputData: cloneRecords(SAMPLE_ETL_ACCOUNTS),
      },
    ],
    pipelines: [
      {
        id: 'seed_source_db',
        name: '1. Seed Source Database (PostgreSQL)',
        task: 'Insert source customer accounts into PostgreSQL wf_etl_source_accounts.',
        pipes: [
          {
            id: 'trigger_manual',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Emit sample customer accounts from Manual trigger',
            config: { triggerId: 'manual' },
          },
          {
            id: 'seed_pg_accounts',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Insert source accounts into PostgreSQL wf_etl_source_accounts',
            config: {
              dialect: 'postgres',
              mode: 'insert',
              table: 'wf_etl_source_accounts',
              upsertKey: 'id',
            },
          },
        ],
        edges: [{ from: 'trigger_manual', to: 'seed_pg_accounts' }],
      },
      {
        id: 'etl_pg_to_sqlite_and_split',
        name: '2. Cross-DB ETL: Fetch Postgres → Map/Transform → SQLite & Split 2 DBs',
        task: 'Extract from PostgreSQL, map fields, compute ARR metrics, verify contract, write SQLite warehouse, and split VIP vs Growth across Postgres & SQLite.',
        pipes: [
          {
            id: 'extract_postgres_source',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Fetch latest 5 customer accounts from PostgreSQL source table',
            config: {
              dialect: 'postgres',
              sql: 'SELECT id, account_code, customer_name, email, region, plan_tier, monthly_spend, status FROM wf_etl_source_accounts ORDER BY id DESC LIMIT 5;',
            },
          },
          {
            id: 'map_canonical_schema',
            role: 'transform',
            type: 'transform.map',
            intent: 'Map source columns into canonical analytics schema',
            config: {
              mappings: {
                id: 'id',
                account_id: 'account_code',
                full_name: 'customer_name',
                contact_email: 'email',
                territory: 'region',
                tier: 'plan_tier',
                mrr_usd: 'monthly_spend',
                account_status: 'status',
              },
              includeOriginal: false,
            },
          },
          {
            id: 'enrich_arr_metrics',
            role: 'transform',
            type: 'transform.script',
            intent: 'Compute annual recurring revenue (arr_usd) and health_tier',
            config: {
              script:
                "return records.map((r) => { const mrr = Number(r.mrr_usd ?? 0); return { ...r, mrr_usd: mrr, arr_usd: mrr * 12, health_tier: mrr >= 200 ? 'enterprise_vip' : 'growth_standard', etl_source_db: 'postgres' }; });",
            },
          },
          {
            id: 'verify_etl_contract',
            role: 'transform',
            type: 'transform.verify',
            intent: 'Verify account_id, contact_email, and positive arr_usd',
            config: {
              rules: [
                { field: 'account_id', op: 'notEmpty', message: 'Account id is required' },
                { field: 'contact_email', op: 'notEmpty', message: 'Contact email is required' },
                { field: 'arr_usd', op: 'gt', value: 0, message: 'ARR must be > 0' },
              ],
              minScore: 1,
              onInvalid: 'reject',
              outputField: 'verification',
            },
          },
          {
            id: 'clean_verified',
            role: 'transform',
            type: 'transform.map',
            intent: 'Project clean verified columns without nested verification payload',
            config: {
              mappings: {
                id: 'id',
                account_id: 'account_id',
                full_name: 'full_name',
                contact_email: 'contact_email',
                territory: 'territory',
                tier: 'tier',
                mrr_usd: 'mrr_usd',
                arr_usd: 'arr_usd',
                account_status: 'account_status',
                health_tier: 'health_tier',
                etl_source_db: 'etl_source_db',
              },
              includeOriginal: false,
            },
          },
          {
            id: 'load_sqlite_warehouse',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Replicate all mapped accounts into SQLite wf_etl_sqlite_warehouse',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_etl_sqlite_warehouse',
              upsertKey: 'id',
            },
          },
          {
            id: 'split_by_territory',
            role: 'transform',
            type: 'transform.split',
            intent: 'Partition batch by territory before routing tiers',
            config: { field: 'territory' },
          },
          {
            id: 'branch_vip_vs_growth',
            role: 'transform',
            type: 'transform.condition',
            intent: 'Split accounts with arr_usd >= 2400 to Postgres VIP mart vs SQLite Growth mart',
            config: {
              field: 'arr_usd',
              operator: 'greaterThanOrEqual',
              value: 2400,
            },
          },
          {
            id: 'tag_pg_vip',
            role: 'transform',
            type: 'transform.script',
            intent: 'Tag destination as postgres_vip_mart',
            config: {
              script: "return records.map((r) => ({ ...r, target_db: 'postgres_vip_mart' }));",
            },
          },
          {
            id: 'sink_postgres_vip_mart',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Insert VIP accounts into PostgreSQL wf_etl_pg_vip_mart',
            config: {
              dialect: 'postgres',
              mode: 'insert',
              table: 'wf_etl_pg_vip_mart',
              upsertKey: 'id',
            },
          },
          {
            id: 'tag_sqlite_growth',
            role: 'transform',
            type: 'transform.script',
            intent: 'Tag destination as sqlite_growth_mart',
            config: {
              script: "return records.map((r) => ({ ...r, target_db: 'sqlite_growth_mart' }));",
            },
          },
          {
            id: 'sink_sqlite_growth_mart',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Insert Growth accounts into SQLite wf_etl_sqlite_growth_mart',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_etl_sqlite_growth_mart',
              upsertKey: 'id',
            },
          },
        ],
        edges: [
          { from: 'extract_postgres_source', to: 'map_canonical_schema' },
          { from: 'map_canonical_schema', to: 'enrich_arr_metrics' },
          { from: 'enrich_arr_metrics', to: 'verify_etl_contract' },
          { from: 'verify_etl_contract', fromPort: 'out', to: 'clean_verified' },
          { from: 'clean_verified', to: 'load_sqlite_warehouse' },
          { from: 'clean_verified', to: 'split_by_territory' },
          { from: 'split_by_territory', to: 'branch_vip_vs_growth' },
          { from: 'branch_vip_vs_growth', fromPort: 'true', to: 'tag_pg_vip' },
          { from: 'tag_pg_vip', to: 'sink_postgres_vip_mart' },
          { from: 'branch_vip_vs_growth', fromPort: 'false', to: 'tag_sqlite_growth' },
          { from: 'tag_sqlite_growth', to: 'sink_sqlite_growth_mart' },
        ],
      },
      {
        id: 'etl_reverse_sqlite_to_pg_audit',
        name: '3. Multi-DB Fetch (SQLite + Postgres) → Merge → Reconcile DB',
        task: 'Fetch rows from SQLite growth mart and PostgreSQL VIP mart, merge both DB streams, insert reconciled ledger in Postgres, and export CSV audit.',
        pipes: [
          {
            id: 'fetch_from_sqlite_mart',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Extract Growth accounts back from SQLite wf_etl_sqlite_growth_mart',
            config: {
              dialect: 'sqlite',
              sql: 'SELECT id, account_id, full_name, territory, tier, arr_usd, health_tier, target_db FROM wf_etl_sqlite_growth_mart ORDER BY id DESC LIMIT 10;',
            },
          },
          {
            id: 'fetch_from_postgres_mart',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Extract VIP accounts back from PostgreSQL wf_etl_pg_vip_mart',
            config: {
              dialect: 'postgres',
              sql: 'SELECT id, account_id, full_name, territory, tier, arr_usd, health_tier, target_db FROM wf_etl_pg_vip_mart ORDER BY id DESC LIMIT 10;',
            },
          },
          {
            id: 'merge_both_databases',
            role: 'transform',
            type: 'transform.merge',
            intent: 'Combine SQLite and PostgreSQL extract streams into one ledger',
            config: {},
          },
          {
            id: 'normalize_reconciled',
            role: 'transform',
            type: 'transform.script',
            intent: 'Coerce Postgres NUMERIC string arr_usd to numeric type before final mapping',
            config: {
              script: 'return records.map((r) => ({ ...r, arr_usd: Number(r.arr_usd ?? 0) }));',
            },
          },
          {
            id: 'map_reconciled_audit',
            role: 'transform',
            type: 'transform.map',
            intent: 'Project reconciled ledger columns with target_db mapped to routed_to_db',
            config: {
              mappings: {
                id: 'id',
                account_id: 'account_id',
                full_name: 'full_name',
                territory: 'territory',
                tier: 'tier',
                arr_usd: 'arr_usd',
                routed_to_db: 'target_db',
              },
              includeOriginal: false,
            },
          },
          {
            id: 'insert_pg_reconciled_ledger',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Write merged cross-DB ledger into PostgreSQL wf_etl_reconciled_ledger',
            config: {
              dialect: 'postgres',
              mode: 'insert',
              table: 'wf_etl_reconciled_ledger',
              upsertKey: 'id',
            },
          },
          {
            id: 'export_reconciled_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export reconciled cross-DB ledger snapshot to etl_cross_db_reconciled.csv',
            config: {
              path: 'etl_cross_db_reconciled.csv',
              columns: ['account_id', 'full_name', 'territory', 'tier', 'arr_usd', 'routed_to_db'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'fetch_from_sqlite_mart', to: 'merge_both_databases' },
          { from: 'fetch_from_postgres_mart', to: 'merge_both_databases' },
          { from: 'merge_both_databases', to: 'normalize_reconciled' },
          { from: 'normalize_reconciled', to: 'map_reconciled_audit' },
          { from: 'map_reconciled_audit', to: 'insert_pg_reconciled_ledger' },
          { from: 'map_reconciled_audit', to: 'export_reconciled_csv' },
        ],
      },
    ],
    dependencies: [
      { from: 'seed_source_db', to: 'etl_pg_to_sqlite_and_split', on: 'success' },
      { from: 'etl_pg_to_sqlite_and_split', to: 'etl_reverse_sqlite_to_pg_audit', on: 'success' },
    ],
  },
};

const MULTI_API_MERGE_TO_DB: SampleWorkflow = {
  id: SAMPLE_MULTI_API_MERGE_TO_DB_WORKFLOW_ID,
  name: '★ Sample · Multi-URL Merge (Parallel, Skip Errors) → Script → Multi-DB',
  document: {
    id: SAMPLE_MULTI_API_MERGE_TO_DB_WORKFLOW_ID,
    name: '★ Sample · Multi-URL Merge (Parallel, Skip Errors) → Script → Multi-DB',
    description:
      'Fetch 3 API endpoints in parallel with HTTP Multi (outputMode: merge, onError: skip), transform the single merged payload in a Script pipe, verify fields, upsert into PostgreSQL + SQLite, and verify in Stage 2. Swap any SQL pipe connection to your own saved database.',
    purpose:
      'Demonstrate HTTP Multi parallel fetch with merged payload output and fault-tolerant skip-on-error feeding a Script pipe and multi-DB SQL upserts.',
    tags: ['sample', 'multi-http', 'parallel', 'merge-payload', 'script', 'postgres', 'sqlite'],
    expectedResult:
      'One merged payload ({ tokyo, berlin, sf }) is transformed into 3 clean rows, upserted into Postgres & SQLite wf_multi_api_merged, and exported to multi_api_merged_report.csv.',
    origin: 'authored',
    triggers: [{ id: 'manual', kind: 'manual', enabled: true }],
    pipelines: [
      {
        id: 'fetch_merge_load',
        name: '1. Multi-URL Parallel Merge → Script → Multi-DB',
        task: 'Call 3 weather endpoints concurrently, merge all JSON payloads into one record, normalize in Script, validate, and upsert to Postgres + SQLite.',
        pipes: [
          {
            id: 'fetch_multi_urls',
            role: 'source',
            type: 'source.api.http.multi',
            intent: 'Fetch Tokyo, Berlin, and San Francisco APIs in parallel and merge payloads',
            config: {
              executionMode: 'parallel',
              outputMode: 'merge',
              onError: 'skip',
              concurrency: 3,
              batchSize: 100,
              endpoints: [
                {
                  id: 'tokyo',
                  url: 'https://api.open-meteo.com/v1/forecast',
                  method: 'GET',
                  query: [
                    { key: 'latitude', value: '35.6895', enabled: true },
                    { key: 'longitude', value: '139.6917', enabled: true },
                    { key: 'current_weather', value: 'true', enabled: true },
                  ],
                },
                {
                  id: 'berlin',
                  url: 'https://api.open-meteo.com/v1/forecast',
                  method: 'GET',
                  query: [
                    { key: 'latitude', value: '52.52', enabled: true },
                    { key: 'longitude', value: '13.405', enabled: true },
                    { key: 'current_weather', value: 'true', enabled: true },
                  ],
                },
                {
                  id: 'sf',
                  url: 'https://api.open-meteo.com/v1/forecast',
                  method: 'GET',
                  query: [
                    { key: 'latitude', value: '37.7749', enabled: true },
                    { key: 'longitude', value: '-122.4194', enabled: true },
                    { key: 'current_weather', value: 'true', enabled: true },
                  ],
                },
              ],
            },
          },
          {
            id: 'transform_merged_payload',
            role: 'transform',
            type: 'transform.script',
            intent: 'Unpack merged { tokyo, berlin, sf } object into normalized database rows',
            config: {
              script:
                "const merged = records[0] ?? {}; const cities = [{ key: 'tokyo', id: 1, label: 'Tokyo' }, { key: 'berlin', id: 2, label: 'Berlin' }, { key: 'sf', id: 3, label: 'San Francisco' }]; const rows = []; for (const c of cities) { const payload = merged[c.key]; if (!payload || payload.ok === false) { rows.push({ id: c.id, city: c.label, temp_c: 0, wind_kmh: 0, fetch_status: 'skipped', observed_at: '' }); continue; } const w = payload.current_weather ?? {}; rows.push({ id: c.id, city: c.label, temp_c: Number(w.temperature ?? 0), wind_kmh: Number(w.windspeed ?? 0), fetch_status: 'ok', observed_at: String(w.time ?? '') }); } return rows;",
            },
          },
          {
            id: 'verify_rows',
            role: 'transform',
            type: 'transform.verify',
            intent: 'Ensure every row has city name and non-negative wind speed',
            config: {
              rules: [
                { field: 'city', op: 'notEmpty', message: 'City name is required' },
                { field: 'wind_kmh', op: 'gte', value: 0, message: 'Wind speed must be >= 0' },
              ],
              minScore: 1,
              onInvalid: 'reject',
              outputField: 'verification',
            },
          },
          {
            id: 'project_db_columns',
            role: 'transform',
            type: 'transform.map',
            intent: 'Select clean columns for SQL upsert',
            config: {
              mappings: {
                id: 'id',
                city: 'city',
                temp_c: 'temp_c',
                wind_kmh: 'wind_kmh',
                fetch_status: 'fetch_status',
                observed_at: 'observed_at',
              },
              includeOriginal: false,
            },
          },
          {
            id: 'upsert_postgres',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert merged API rows into PostgreSQL wf_multi_api_merged',
            config: {
              dialect: 'postgres',
              mode: 'insert',
              table: 'wf_multi_api_merged',
              upsertKey: 'id',
            },
          },
          {
            id: 'upsert_sqlite',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert merged API rows into SQLite wf_multi_api_merged',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_multi_api_merged',
              upsertKey: 'id',
            },
          },
        ],
        edges: [
          { from: 'fetch_multi_urls', to: 'transform_merged_payload' },
          { from: 'transform_merged_payload', to: 'verify_rows' },
          { from: 'verify_rows', fromPort: 'out', to: 'project_db_columns' },
          { from: 'project_db_columns', to: 'upsert_postgres' },
          { from: 'project_db_columns', to: 'upsert_sqlite' },
        ],
      },
      {
        id: 'verify_loaded_snapshots',
        name: '2. Verify Loaded DB Rows → CSV Export',
        task: 'Query loaded rows back from PostgreSQL and write a verification CSV.',
        pipes: [
          {
            id: 'read_pg_snapshots',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Read back upserted multi-API rows from PostgreSQL',
            config: {
              dialect: 'postgres',
              sql: 'SELECT id, city, temp_c, wind_kmh, fetch_status, observed_at FROM wf_multi_api_merged ORDER BY id ASC;',
            },
          },
          {
            id: 'export_merged_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Write verification snapshot to multi_api_merged_report.csv',
            config: {
              path: 'multi_api_merged_report.csv',
              columns: ['id', 'city', 'temp_c', 'wind_kmh', 'fetch_status', 'observed_at'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [{ from: 'read_pg_snapshots', to: 'export_merged_csv' }],
      },
    ],
    dependencies: [{ from: 'fetch_merge_load', to: 'verify_loaded_snapshots', on: 'success' }],
  },
};

const LINEAR_API_FAILFAST_DB: SampleWorkflow = {
  id: SAMPLE_LINEAR_API_FAILFAST_DB_WORKFLOW_ID,
  name: '★ Sample · Multi-URL Linear (Stop on Failure) → Script → DB',
  document: {
    id: SAMPLE_LINEAR_API_FAILFAST_DB_WORKFLOW_ID,
    name: '★ Sample · Multi-URL Linear (Stop on Failure) → Script → DB',
    description:
      'Run 3 API calls sequentially in order (HTTP Multi with executionMode: linear, onError: fail, outputMode: merge), combine geocoding + weather + air quality in a Script pipe, validate, and upsert into PostgreSQL + SQLite.',
    purpose:
      'Show ordered linear multi-URL fetching with stop-on-failure semantics and multi-endpoint payload joining before database insertion.',
    tags: ['sample', 'multi-http', 'linear', 'fail-fast', 'merge-payload', 'script', 'postgres', 'sqlite'],
    expectedResult:
      'Geocoding, forecast, and air quality endpoints run sequentially; any error stops immediately; valid combined city-environment metrics upsert into wf_linear_city_env.',
    origin: 'authored',
    triggers: [{ id: 'manual', kind: 'manual', enabled: true }],
    pipelines: [
      {
        id: 'linear_fetch_and_load',
        name: '1. Linear Multi-URL → Join Payloads → DB Upsert',
        task: 'Fetch city metadata, weather, and air quality in strict linear sequence, stop on any failure, join in Script, and upsert to Postgres + SQLite.',
        pipes: [
          {
            id: 'fetch_ordered_apis',
            role: 'source',
            type: 'source.api.http.multi',
            intent: 'Execute 3 endpoints linearly and abort immediately on failure',
            config: {
              executionMode: 'linear',
              outputMode: 'merge',
              onError: 'fail',
              concurrency: 0,
              batchSize: 100,
              endpoints: [
                {
                  id: 'city_meta',
                  url: 'https://geocoding-api.open-meteo.com/v1/search',
                  method: 'GET',
                  query: [
                    { key: 'name', value: 'Tokyo', enabled: true },
                    { key: 'count', value: '1', enabled: true },
                  ],
                },
                {
                  id: 'forecast',
                  url: 'https://api.open-meteo.com/v1/forecast',
                  method: 'GET',
                  query: [
                    { key: 'latitude', value: '35.6895', enabled: true },
                    { key: 'longitude', value: '139.6917', enabled: true },
                    { key: 'current_weather', value: 'true', enabled: true },
                  ],
                },
                {
                  id: 'air_quality',
                  url: 'https://air-quality-api.open-meteo.com/v1/air-quality',
                  method: 'GET',
                  query: [
                    { key: 'latitude', value: '35.6895', enabled: true },
                    { key: 'longitude', value: '139.6917', enabled: true },
                    { key: 'current', value: 'pm10,pm2_5', enabled: true },
                  ],
                },
              ],
            },
          },
          {
            id: 'join_city_environment',
            role: 'transform',
            type: 'transform.script',
            intent: 'Combine city metadata, weather forecast, and air quality into one record',
            config: {
              script:
                "const m = records[0] ?? {}; const city = m.city_meta?.results?.[0] ?? {}; const weather = m.forecast?.current_weather ?? {}; const air = m.air_quality?.current ?? {}; return [{ id: Number(city.id ?? 1850147), city: String(city.name ?? 'Tokyo'), country: String(city.country ?? 'Japan'), population: Number(city.population ?? 0), temp_c: Number(weather.temperature ?? 0), wind_kmh: Number(weather.windspeed ?? 0), pm2_5: Number(air.pm2_5 ?? 0), pm10: Number(air.pm10 ?? 0), observed_at: String(weather.time ?? '') }];",
            },
          },
          {
            id: 'verify_env_record',
            role: 'transform',
            type: 'transform.verify',
            intent: 'Validate city name and non-negative air quality metrics',
            config: {
              rules: [
                { field: 'city', op: 'notEmpty', message: 'City name required' },
                { field: 'pm2_5', op: 'gte', value: 0, message: 'PM2.5 must be >= 0' },
              ],
              minScore: 1,
              onInvalid: 'reject',
              outputField: 'verification',
            },
          },
          {
            id: 'clean_env_columns',
            role: 'transform',
            type: 'transform.map',
            intent: 'Drop verification metadata before SQL insert',
            config: {
              mappings: {
                id: 'id',
                city: 'city',
                country: 'country',
                population: 'population',
                temp_c: 'temp_c',
                wind_kmh: 'wind_kmh',
                pm2_5: 'pm2_5',
                pm10: 'pm10',
                observed_at: 'observed_at',
              },
              includeOriginal: false,
            },
          },
          {
            id: 'upsert_pg_env',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert joined city environment snapshot to PostgreSQL wf_linear_city_env',
            config: {
              dialect: 'postgres',
              mode: 'insert',
              table: 'wf_linear_city_env',
              upsertKey: 'id',
            },
          },
          {
            id: 'upsert_sqlite_env',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert joined city environment snapshot to SQLite wf_linear_city_env',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_linear_city_env',
              upsertKey: 'id',
            },
          },
        ],
        edges: [
          { from: 'fetch_ordered_apis', to: 'join_city_environment' },
          { from: 'join_city_environment', to: 'verify_env_record' },
          { from: 'verify_env_record', fromPort: 'out', to: 'clean_env_columns' },
          { from: 'clean_env_columns', to: 'upsert_pg_env' },
          { from: 'clean_env_columns', to: 'upsert_sqlite_env' },
        ],
      },
    ],
  },
};

const MULTI_DB_ETL_CONSOLIDATE: SampleWorkflow = {
  id: SAMPLE_MULTI_DB_ETL_CONSOLIDATE_WORKFLOW_ID,
  name: '★ Sample · Multi-DB ETL (Postgres + SQLite) → Warehouse',
  document: {
    id: SAMPLE_MULTI_DB_ETL_CONSOLIDATE_WORKFLOW_ID,
    name: '★ Sample · Multi-DB ETL (Postgres + SQLite) → Warehouse',
    description:
      'End-to-end Multi-Database ETL: Stage 1 seeds North orders in PostgreSQL and South orders in SQLite; Stage 2 extracts from both databases in parallel, merges streams, converts currencies to USD in Script, quarantines negative amounts via Verify, and loads a consolidated warehouse table + CSV. Swap any SQL pipe connection to MySQL, SQL Server, Oracle, or DuckDB.',
    purpose:
      'Provide a ready-to-run multi-database ETL template combining parallel DB extracts, merge fan-in, currency normalization, quality quarantine, dual warehouse sinks, and CSV export.',
    tags: ['sample', 'etl', 'multi-db', 'postgres', 'sqlite', 'merge', 'verify', 'warehouse'],
    expectedResult:
      '4 valid regional orders from Postgres + SQLite merge into normalized USD totals in wf_etl_warehouse_orders (both Postgres & SQLite) + multi_db_etl_warehouse.csv, while the negative-subtotal row is quarantined into SQLite wf_etl_quarantine + multi_db_etl_quarantine.csv.',
    origin: 'authored',
    triggers: [
      {
        id: 'manual',
        kind: 'manual',
        enabled: true,
        inputData: cloneRecords(SAMPLE_MULTI_DB_ORDERS),
      },
    ],
    pipelines: [
      {
        id: 'seed_regional_dbs',
        name: '1. Seed Regional Source DBs (Postgres + SQLite)',
        task: 'Route North orders into PostgreSQL and South orders into SQLite so Stage 2 can extract from two separate databases.',
        pipes: [
          {
            id: 'trigger_orders',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Emit 5 regional sample orders (4 valid, 1 negative subtotal)',
            config: {},
          },
          {
            id: 'route_region',
            role: 'transform',
            type: 'transform.condition',
            intent: 'Route north region orders to Postgres and south region orders to SQLite',
            config: {
              field: 'region',
              operator: 'equals',
              value: 'north',
            },
          },
          {
            id: 'seed_pg_north',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Seed North regional orders in PostgreSQL wf_etl_orders_north',
            config: {
              dialect: 'postgres',
              mode: 'insert',
              table: 'wf_etl_orders_north',
              upsertKey: 'id',
            },
          },
          {
            id: 'seed_sqlite_south',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Seed South regional orders in SQLite wf_etl_orders_south',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_etl_orders_south',
              upsertKey: 'id',
            },
          },
        ],
        edges: [
          { from: 'trigger_orders', to: 'route_region' },
          { from: 'route_region', fromPort: 'true', to: 'seed_pg_north' },
          { from: 'route_region', fromPort: 'false', to: 'seed_sqlite_south' },
        ],
      },
      {
        id: 'consolidate_to_warehouse',
        name: '2. Extract 2 DBs → Merge & Normalize → Warehouse & CSV',
        task: 'Extract from Postgres + SQLite, merge streams, convert currencies to USD, quarantine invalid rows, and load consolidated warehouse tables.',
        pipes: [
          {
            id: 'extract_pg_north',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Extract North regional orders from PostgreSQL',
            config: {
              dialect: 'postgres',
              sql: "SELECT id, order_code, customer, region, currency, subtotal, status, 'postgres' AS source_db FROM wf_etl_orders_north ORDER BY id ASC;",
            },
          },
          {
            id: 'extract_sqlite_south',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Extract South regional orders from SQLite',
            config: {
              dialect: 'sqlite',
              sql: "SELECT id, order_code, customer, region, currency, subtotal, status, 'sqlite' AS source_db FROM wf_etl_orders_south ORDER BY id ASC;",
            },
          },
          {
            id: 'merge_db_extracts',
            role: 'transform',
            type: 'transform.merge',
            intent: 'Combine PostgreSQL and SQLite extracts into one ETL stream',
            config: {},
          },
          {
            id: 'normalize_currency_usd',
            role: 'transform',
            type: 'transform.script',
            intent: 'Convert EUR/GBP/USD subtotals to normalized amount_usd and priority tier',
            config: {
              script:
                "const FX = { USD: 1, EUR: 1.09, GBP: 1.27 }; return records.map((r) => { const raw = Number(r.subtotal ?? 0); const rate = FX[String(r.currency ?? 'USD').toUpperCase()] ?? 1; const amountUsd = Math.round(raw * rate * 100) / 100; return { ...r, subtotal: raw, amount_usd: amountUsd, priority: amountUsd >= 400 ? 'high' : 'standard' }; });",
            },
          },
          {
            id: 'verify_order_quality',
            role: 'transform',
            type: 'transform.verify',
            intent: 'Reject orders with non-positive amount_usd or missing order_code',
            config: {
              rules: [
                { field: 'order_code', op: 'notEmpty', message: 'Order code is required' },
                { field: 'amount_usd', op: 'gt', value: 0, message: 'USD amount must be positive' },
              ],
              minScore: 1,
              onInvalid: 'reject',
              outputField: 'verification',
            },
          },
          {
            id: 'quarantine_bad_orders',
            role: 'transform',
            type: 'transform.script',
            intent: 'Tag rejected rows for quarantine inspection',
            config: {
              script: "return records.map((r) => ({ order_code: r.order_code, source_db: r.source_db, amount_usd: r.amount_usd, reason: 'failed_etl_quality' }));",
            },
          },
          {
            id: 'sink_quarantine_db',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Persist quarantined orders into SQLite wf_etl_quarantine for inspection',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_etl_quarantine',
              upsertKey: 'order_code',
            },
          },
          {
            id: 'sink_quarantine_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export quarantined orders to multi_db_etl_quarantine.csv',
            config: {
              path: 'multi_db_etl_quarantine.csv',
              columns: ['order_code', 'source_db', 'amount_usd', 'reason'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
          {
            id: 'map_warehouse_schema',
            role: 'transform',
            type: 'transform.map',
            intent: 'Project clean canonical warehouse columns',
            config: {
              mappings: {
                id: 'id',
                order_code: 'order_code',
                customer: 'customer',
                region: 'region',
                source_db: 'source_db',
                currency: 'currency',
                amount_usd: 'amount_usd',
                priority: 'priority',
                status: 'status',
              },
              includeOriginal: false,
            },
          },
          {
            id: 'load_pg_warehouse',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert consolidated orders into PostgreSQL wf_etl_warehouse_orders',
            config: {
              dialect: 'postgres',
              mode: 'insert',
              table: 'wf_etl_warehouse_orders',
              upsertKey: 'id',
            },
          },
          {
            id: 'load_sqlite_warehouse',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert consolidated orders into SQLite wf_etl_warehouse_orders',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_etl_warehouse_orders',
              upsertKey: 'id',
            },
          },
          {
            id: 'export_warehouse_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export consolidated warehouse orders to multi_db_etl_warehouse.csv',
            config: {
              path: 'multi_db_etl_warehouse.csv',
              columns: ['order_code', 'customer', 'region', 'source_db', 'currency', 'amount_usd', 'priority', 'status'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'extract_pg_north', to: 'merge_db_extracts' },
          { from: 'extract_sqlite_south', to: 'merge_db_extracts' },
          { from: 'merge_db_extracts', to: 'normalize_currency_usd' },
          { from: 'normalize_currency_usd', to: 'verify_order_quality' },
          { from: 'verify_order_quality', fromPort: 'rejects', to: 'quarantine_bad_orders' },
          { from: 'quarantine_bad_orders', to: 'sink_quarantine_db' },
          { from: 'quarantine_bad_orders', to: 'sink_quarantine_csv' },
          { from: 'verify_order_quality', fromPort: 'out', to: 'map_warehouse_schema' },
          { from: 'map_warehouse_schema', to: 'load_pg_warehouse' },
          { from: 'map_warehouse_schema', to: 'load_sqlite_warehouse' },
          { from: 'map_warehouse_schema', to: 'export_warehouse_csv' },
        ],
      },
    ],
    dependencies: [{ from: 'seed_regional_dbs', to: 'consolidate_to_warehouse', on: 'success' }],
  },
};

const PARTIAL_FAILURE_RECOVERY: SampleWorkflow = {
  id: SAMPLE_PARTIAL_FAILURE_RECOVERY_WORKFLOW_ID,
  name: '★ Sample · Edge Case · Partial API Failure & Dead-Letter Recovery',
  document: {
    id: SAMPLE_PARTIAL_FAILURE_RECOVERY_WORKFLOW_ID,
    name: '★ Sample · Edge Case · Partial API Failure & Dead-Letter Recovery',
    description:
      'Edge case: HTTP Multi (parallel + merge + onError: skip) calls 2 healthy endpoints alongside 1 intentionally failing 404 endpoint. Script separates healthy data from { ok: false, error } payloads, routes healthy rows vs dead-letter diagnostics to separate SQLite tables + CSV, and Stage 2 runs with dependency on: always.',
    purpose:
      'Verify fault-tolerant partial failure handling, dead-letter routing, and on: always downstream audit stages.',
    tags: ['sample', 'edge-case', 'multi-http', 'skip-on-error', 'dead-letter', 'sqlite'],
    expectedResult:
      'Healthy endpoints (tokyo, paris) upsert into wf_edge_healthy_snapshots, the broken endpoint lands in wf_edge_api_dead_letter + edge_api_dead_letter.csv, and Stage 2 always audits both tables.',
    origin: 'authored',
    triggers: [{ id: 'manual', kind: 'manual', enabled: true }],
    pipelines: [
      {
        id: 'partial_api_ingest',
        name: '1. Multi-URL Partial Failure → Split Healthy vs Dead-Letter',
        task: 'Call 2 valid APIs + 1 intentionally failing 404 endpoint with onError: skip, classify errors in Script, and persist healthy rows and error diagnostics separately.',
        pipes: [
          {
            id: 'fetch_with_broken_endpoint',
            role: 'source',
            type: 'source.api.http.multi',
            intent: 'Fetch 2 live endpoints + 1 broken 404 endpoint without aborting the run',
            config: {
              executionMode: 'parallel',
              outputMode: 'merge',
              onError: 'skip',
              concurrency: 3,
              batchSize: 100,
              endpoints: [
                {
                  id: 'tokyo',
                  url: 'https://api.open-meteo.com/v1/forecast',
                  method: 'GET',
                  query: [
                    { key: 'latitude', value: '35.6895', enabled: true },
                    { key: 'longitude', value: '139.6917', enabled: true },
                    { key: 'current_weather', value: 'true', enabled: true },
                  ],
                },
                {
                  id: 'paris',
                  url: 'https://api.open-meteo.com/v1/forecast',
                  method: 'GET',
                  query: [
                    { key: 'latitude', value: '48.8566', enabled: true },
                    { key: 'longitude', value: '2.3522', enabled: true },
                    { key: 'current_weather', value: 'true', enabled: true },
                  ],
                },
                {
                  id: 'broken_hub',
                  url: 'https://api.open-meteo.com/v1/nonexistent-edge-case-endpoint',
                  method: 'GET',
                  query: [],
                },
              ],
            },
          },
          {
            id: 'classify_endpoint_health',
            role: 'transform',
            type: 'transform.script',
            intent: 'Inspect each endpoint payload and flag { ok: false, error } failures',
            config: {
              script:
                "const merged = records[0] ?? {}; const defs = [{ id: 1, key: 'tokyo' }, { id: 2, key: 'paris' }, { id: 3, key: 'broken_hub' }]; return defs.map((d) => { const p = merged[d.key]; if (!p || p.ok === false) { return { id: d.id, endpoint: d.key, has_error: true, temp_c: 0, error_message: String(p?.error ?? 'empty payload') }; } return { id: d.id, endpoint: d.key, has_error: false, temp_c: Number(p.current_weather?.temperature ?? 0), error_message: '' }; });",
            },
          },
          {
            id: 'route_errors',
            role: 'transform',
            type: 'transform.condition',
            intent: 'Route failed endpoints to dead-letter table and healthy endpoints to snapshot table',
            config: {
              field: 'has_error',
              operator: 'equals',
              value: true,
            },
          },
          {
            id: 'map_dead_letter',
            role: 'transform',
            type: 'transform.map',
            intent: 'Project dead-letter diagnostic columns',
            config: {
              mappings: {
                id: 'id',
                endpoint: 'endpoint',
                error_message: 'error_message',
              },
              includeOriginal: false,
            },
          },
          {
            id: 'sink_dead_letter_db',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Persist failed endpoint errors into SQLite wf_edge_api_dead_letter',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_edge_api_dead_letter',
              upsertKey: 'id',
            },
          },
          {
            id: 'sink_dead_letter_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export failed endpoint errors to edge_api_dead_letter.csv',
            config: {
              path: 'edge_api_dead_letter.csv',
              columns: ['id', 'endpoint', 'error_message'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
          {
            id: 'map_healthy_rows',
            role: 'transform',
            type: 'transform.map',
            intent: 'Project healthy endpoint columns',
            config: {
              mappings: {
                id: 'id',
                endpoint: 'endpoint',
                temp_c: 'temp_c',
              },
              includeOriginal: false,
            },
          },
          {
            id: 'sink_healthy_db',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert healthy endpoint data into SQLite wf_edge_healthy_snapshots',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_edge_healthy_snapshots',
              upsertKey: 'id',
            },
          },
        ],
        edges: [
          { from: 'fetch_with_broken_endpoint', to: 'classify_endpoint_health' },
          { from: 'classify_endpoint_health', to: 'route_errors' },
          { from: 'route_errors', fromPort: 'true', to: 'map_dead_letter' },
          { from: 'map_dead_letter', to: 'sink_dead_letter_db' },
          { from: 'map_dead_letter', to: 'sink_dead_letter_csv' },
          { from: 'route_errors', fromPort: 'false', to: 'map_healthy_rows' },
          { from: 'map_healthy_rows', to: 'sink_healthy_db' },
        ],
      },
      {
        id: 'audit_always_stage',
        name: '2. Always-Run Reconciliation Audit',
        task: 'Run regardless of Stage 1 outcome (on: always) to read back healthy snapshots from SQLite.',
        pipes: [
          {
            id: 'read_healthy_audit',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Query healthy rows saved during Stage 1',
            config: {
              dialect: 'sqlite',
              sql: 'SELECT id, endpoint, temp_c FROM wf_edge_healthy_snapshots ORDER BY id ASC;',
            },
          },
          {
            id: 'write_audit_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export healthy snapshot audit to edge_healthy_audit.csv',
            config: {
              path: 'edge_healthy_audit.csv',
              columns: ['id', 'endpoint', 'temp_c'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [{ from: 'read_healthy_audit', to: 'write_audit_csv' }],
      },
    ],
    dependencies: [{ from: 'partial_api_ingest', to: 'audit_always_stage', on: 'always' }],
  },
};

const DEDUPE_NULLS_QUARANTINE_ETL: SampleWorkflow = {
  id: SAMPLE_DEDUPE_NULLS_QUARANTINE_ETL_WORKFLOW_ID,
  name: '★ Sample · Edge Case · Nulls, Duplicates, Unicode & Quarantine ETL',
  document: {
    id: SAMPLE_DEDUPE_NULLS_QUARANTINE_ETL_WORKFLOW_ID,
    name: '★ Sample · Edge Case · Nulls, Duplicates, Unicode & Quarantine ETL',
    description:
      'Runs 100% locally (SQLite, no external DB or internet required). Cleans dirty records with duplicate IDs (last-write-wins), null emails, whitespace-only names, formatted currency ("$1,350.00"), NaN/negative amounts, Unicode/emoji, and SQL-quote strings ("O\'Brien", "DROP TABLE"), then splits clean rows vs quarantined rejects into SQLite + CSV.',
    purpose:
      'Exercise data-cleansing edge cases, parameterized SQL safety on hostile strings, deduplication, and Verify rejection quarantine.',
    tags: ['sample', 'edge-case', 'etl', 'dedupe', 'unicode', 'quarantine', 'sqlite'],
    expectedResult:
      'Deduplicated valid rows (id 301 v2, id 302 with $0 boundary & SQL-quote name) load safely into wf_edge_clean_customers; blank/null/negative/NaN rows (303, 304, 305) quarantine into wf_edge_quarantine + edge_quarantine.csv.',
    origin: 'authored',
    triggers: [
      {
        id: 'manual',
        kind: 'manual',
        enabled: true,
        inputData: cloneRecords(SAMPLE_DIRTY_ETL_RECORDS),
      },
    ],
    pipelines: [
      {
        id: 'cleanse_and_quarantine',
        name: '1. Dedupe, Parse Dirty Data & Quarantine Rejects',
        task: 'Deduplicate by id, trim whitespace, parse currency strings, validate with Verify, and separate clean vs quarantined rows into SQLite + CSV.',
        pipes: [
          {
            id: 'trigger_dirty_rows',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Emit 6 dirty edge-case rows (duplicates, nulls, NaN, negative, Unicode, SQL quotes)',
            config: {},
          },
          {
            id: 'cleanse_and_dedupe',
            role: 'transform',
            type: 'transform.script',
            intent: 'Deduplicate by id (last-write-wins), trim strings, and parse currency numbers safely',
            config: {
              script:
                "const byId = new Map(); for (const r of records) { const id = Number(r.id); const name = String(r.name ?? '').trim(); const email = typeof r.email === 'string' ? r.email.trim() : ''; const rawAmt = String(r.amount ?? '').replace(/[$,\\s]/g, ''); const parsed = rawAmt === '' ? Number.NaN : Number(rawAmt); byId.set(id, { id, name, email, amount: Number.isFinite(parsed) ? parsed : -1, raw_amount: String(r.amount ?? ''), status: String(r.status ?? 'unknown').trim() }); } return Array.from(byId.values());",
            },
          },
          {
            id: 'verify_clean_rows',
            role: 'transform',
            type: 'transform.verify',
            intent: 'Require non-empty name, non-empty email, and amount >= 0 (allowing $0 boundary)',
            config: {
              rules: [
                { field: 'name', op: 'notEmpty', message: 'Customer name required after trim' },
                { field: 'email', op: 'notEmpty', message: 'Email required' },
                { field: 'amount', op: 'gte', value: 0, message: 'Amount must be >= 0' },
              ],
              minScore: 1,
              onInvalid: 'reject',
              outputField: 'verification',
            },
          },
          {
            id: 'project_clean_customers',
            role: 'transform',
            type: 'transform.map',
            intent: 'Select clean customer columns',
            config: {
              mappings: {
                id: 'id',
                name: 'name',
                email: 'email',
                amount: 'amount',
                status: 'status',
              },
              includeOriginal: false,
            },
          },
          {
            id: 'load_clean_sqlite',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert clean rows (including Unicode & SQL quotes safely via bind params) into SQLite',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_edge_clean_customers',
              upsertKey: 'id',
            },
          },
          {
            id: 'export_clean_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export clean customers to edge_clean_customers.csv',
            config: {
              path: 'edge_clean_customers.csv',
              columns: ['id', 'name', 'email', 'amount', 'status'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
          {
            id: 'format_quarantine_rows',
            role: 'transform',
            type: 'transform.script',
            intent: 'Format rejected rows with flat quarantine reason for SQLite + CSV',
            config: {
              script:
                "return records.map((r) => ({ id: Number(r.id), name: String(r.name ?? ''), email: String(r.email ?? ''), raw_amount: String(r.raw_amount ?? ''), reason: 'failed_validation' }));",
            },
          },
          {
            id: 'load_quarantine_sqlite',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Record rejected dirty rows in SQLite wf_edge_quarantine',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_edge_quarantine',
              upsertKey: 'id',
            },
          },
          {
            id: 'export_quarantine_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export rejected rows to edge_quarantine.csv',
            config: {
              path: 'edge_quarantine.csv',
              columns: ['id', 'name', 'email', 'raw_amount', 'reason'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'trigger_dirty_rows', to: 'cleanse_and_dedupe' },
          { from: 'cleanse_and_dedupe', to: 'verify_clean_rows' },
          { from: 'verify_clean_rows', fromPort: 'out', to: 'project_clean_customers' },
          { from: 'project_clean_customers', to: 'load_clean_sqlite' },
          { from: 'project_clean_customers', to: 'export_clean_csv' },
          { from: 'verify_clean_rows', fromPort: 'rejects', to: 'format_quarantine_rows' },
          { from: 'format_quarantine_rows', to: 'load_quarantine_sqlite' },
          { from: 'format_quarantine_rows', to: 'export_quarantine_csv' },
        ],
      },
    ],
  },
};

const EMPTY_BATCH_AND_LOOP_EDGE: SampleWorkflow = {
  id: SAMPLE_EMPTY_BATCH_AND_LOOP_EDGE_WORKFLOW_ID,
  name: '★ Sample · Edge Case · Empty Branch Merge, Split/Loop & Failure/Always Stages',
  document: {
    id: SAMPLE_EMPTY_BATCH_AND_LOOP_EDGE_WORKFLOW_ID,
    name: '★ Sample · Edge Case · Empty Branch Merge, Split/Loop & Failure/Always Stages',
    description:
      'Runs 100% locally (SQLite, no external DB or internet required). Every record takes the true branch while the false branch receives 0 rows, proving Split + Loop + Merge complete without stalling on empty branches. Also demonstrates on: failure (skipped on success) and on: always (runs regardless) stage dependencies.',
    purpose:
      'Test empty condition branches feeding a Merge node, single-row Loop chunking after Split, and failure/always pipeline dependency edges.',
    tags: ['sample', 'edge-case', 'empty-branch', 'split', 'loop', 'merge', 'sqlite'],
    expectedResult:
      'Stage 1 processes all 3 priority rows through the non-empty branch and merges cleanly with the empty false branch into wf_edge_empty_branch_out; Stage 2 (on: failure) is skipped; Stage 3 (on: always) exports edge_empty_branch_summary.csv.',
    origin: 'authored',
    triggers: [
      {
        id: 'manual',
        kind: 'manual',
        enabled: true,
        inputData: cloneRecords(SAMPLE_EMPTY_BRANCH_ROWS),
      },
    ],
    pipelines: [
      {
        id: 'empty_branch_pipeline',
        name: '1. Empty False Branch + Split/Loop + Merge → SQLite',
        task: 'Send 100% of rows down the true branch (0 down false), split & loop per group, merge back cleanly, and upsert into SQLite.',
        pipes: [
          {
            id: 'trigger_priority',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Emit 3 rows where all match lane === priority',
            config: {},
          },
          {
            id: 'branch_lane',
            role: 'transform',
            type: 'transform.condition',
            intent: 'Route priority rows to true (all 3) and standard rows to false (0 rows)',
            config: {
              field: 'lane',
              operator: 'equals',
              value: 'priority',
            },
          },
          {
            id: 'split_group',
            role: 'transform',
            type: 'transform.split',
            intent: 'Split true-branch rows by group',
            config: { field: 'group' },
          },
          {
            id: 'loop_single',
            role: 'transform',
            type: 'logic.loop',
            intent: 'Process 1 row per loop chunk',
            config: { size: 1, maxIterations: 50 },
          },
          {
            id: 'tag_priority_branch',
            role: 'transform',
            type: 'transform.script',
            intent: 'Stamp branch = priority_handled',
            config: {
              script: "return records.map((r) => ({ ...r, handled_by: 'priority_branch' }));",
            },
          },
          {
            id: 'tag_empty_branch',
            role: 'transform',
            type: 'transform.script',
            intent: 'Empty branch transform (receives 0 records)',
            config: {
              script: "return records.map((r) => ({ ...r, handled_by: 'standard_branch' }));",
            },
          },
          {
            id: 'merge_branches',
            role: 'transform',
            type: 'transform.merge',
            intent: 'Merge non-empty true branch with empty false branch without stalling',
            config: {},
          },
          {
            id: 'save_merged_sqlite',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert merged rows into SQLite wf_edge_empty_branch_out',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_edge_empty_branch_out',
              upsertKey: 'id',
            },
          },
        ],
        edges: [
          { from: 'trigger_priority', to: 'branch_lane' },
          { from: 'branch_lane', fromPort: 'true', to: 'split_group' },
          { from: 'split_group', to: 'loop_single' },
          { from: 'loop_single', to: 'tag_priority_branch' },
          { from: 'tag_priority_branch', to: 'merge_branches' },
          { from: 'branch_lane', fromPort: 'false', to: 'tag_empty_branch' },
          { from: 'tag_empty_branch', to: 'merge_branches' },
          { from: 'merge_branches', to: 'save_merged_sqlite' },
        ],
      },
      {
        id: 'fallback_on_failure',
        name: '2. Failure Fallback (Skipped When Stage 1 Succeeds)',
        task: 'Only runs when Stage 1 fails (dependency on: failure).',
        pipes: [
          {
            id: 'emit_failure_notice',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Record fallback check from SQLite when Stage 1 fails',
            config: {
              dialect: 'sqlite',
              sql: "SELECT 1 AS id, 'stage_1_failed' AS status;",
            },
          },
          {
            id: 'write_failure_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Write fallback failure marker CSV',
            config: {
              path: 'edge_failure_fallback.csv',
              columns: ['id', 'status'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [{ from: 'emit_failure_notice', to: 'write_failure_csv' }],
      },
      {
        id: 'always_summary',
        name: '3. Always-Run Summary Export',
        task: 'Always runs after Stage 1 (on: always) to summarize rows written to SQLite.',
        pipes: [
          {
            id: 'query_branch_summary',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Read merged rows back from SQLite wf_edge_empty_branch_out',
            config: {
              dialect: 'sqlite',
              sql: 'SELECT id, lane, score, handled_by FROM wf_edge_empty_branch_out ORDER BY id ASC;',
            },
          },
          {
            id: 'export_branch_summary_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Write summary CSV edge_empty_branch_summary.csv',
            config: {
              path: 'edge_empty_branch_summary.csv',
              columns: ['id', 'lane', 'score', 'handled_by'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [{ from: 'query_branch_summary', to: 'export_branch_summary_csv' }],
      },
    ],
    dependencies: [
      { from: 'empty_branch_pipeline', to: 'fallback_on_failure', on: 'failure' },
      { from: 'empty_branch_pipeline', to: 'always_summary', on: 'always' },
    ],
  },
};

const CDC_WATERMARK_INCREMENTAL_SYNC: SampleWorkflow = {
  id: SAMPLE_CDC_WATERMARK_INCREMENTAL_SYNC_WORKFLOW_ID,
  name: '★ Sample · CDC Watermark Incremental Sync & Audit Log',
  document: {
    id: SAMPLE_CDC_WATERMARK_INCREMENTAL_SYNC_WORKFLOW_ID,
    name: '★ Sample · CDC Watermark Incremental Sync & Audit Log',
    description:
      'Change Data Capture (CDC) and incremental watermark sync pattern. Processes changed customer records past a watermark timestamp, computes audit metadata and USD balance, upserts SQLite warehouse tables, and emits an incremental changes CSV.',
    purpose:
      'Demonstrate incremental Change Data Capture (CDC), watermark timestamp filtering, balance transformation, and audit trail logging.',
    tags: ['sample', 'cdc', 'incremental', 'watermark', 'audit-log', 'sqlite'],
    expectedResult:
      'Extracts 3 customer change records, calculates USD balance and audit identifiers, upserts wf_warehouse_customers and wf_cdc_audit_log, and writes cdc_incremental_export.csv.',
    origin: 'authored',
    triggers: [
      {
        id: 'manual',
        kind: 'manual',
        enabled: true,
        inputData: cloneRecords(SAMPLE_CDC_CUSTOMER_CHANGES),
      },
    ],
    pipelines: [
      {
        id: 'cdc_pipeline',
        name: 'CDC Delta Extraction & Upsert',
        task: 'Extracts changed rows past watermark, computes audit logs, and writes to warehouse and audit tables.',
        pipes: [
          {
            id: 'trigger_delta_stream',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Emit customer change events past watermark timestamp 2026-11-20T00:00:00Z',
            config: {},
          },
          {
            id: 'compute_delta_and_audit',
            role: 'transform',
            type: 'transform.script',
            intent: 'Format warehouse fields, calculate balance in USD, and generate audit tracking hashes',
            config: {
              script: `return records.map((r, idx) => ({
  customer_id: String(r.customer_id),
  customer_name: String(r.name),
  subscription_tier: String(r.plan).toUpperCase(),
  balance_usd: Number((r.balance_cents / 100).toFixed(2)),
  change_op: String(r.op),
  watermark_ts: String(r.updated_at),
  audit_id: \`AUDIT-\${r.customer_id}-\${Date.parse(r.updated_at) || idx}\`,
  synced_at: new Date().toISOString()
}));`,
            },
          },
          {
            id: 'sink_warehouse_customers',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert latest customer state to SQLite warehouse table wf_warehouse_customers',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_warehouse_customers',
              upsertKey: 'customer_id',
              createTableIfMissing: true,
            },
          },
          {
            id: 'sink_cdc_audit_log',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Append immutable CDC change event record to wf_cdc_audit_log',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_cdc_audit_log',
              upsertKey: 'audit_id',
              createTableIfMissing: true,
            },
          },
          {
            id: 'sink_cdc_export_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export incremental CDC records to cdc_incremental_export.csv',
            config: {
              path: 'cdc_incremental_export.csv',
              columns: ['audit_id', 'customer_id', 'customer_name', 'subscription_tier', 'balance_usd', 'change_op', 'watermark_ts'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'trigger_delta_stream', to: 'compute_delta_and_audit' },
          { from: 'compute_delta_and_audit', to: 'sink_warehouse_customers' },
          { from: 'compute_delta_and_audit', to: 'sink_cdc_audit_log' },
          { from: 'compute_delta_and_audit', to: 'sink_cdc_export_csv' },
        ],
      },
    ],
  },
};

const WEBHOOK_INGEST_AGGREGATE_DB: SampleWorkflow = {
  id: SAMPLE_WEBHOOK_INGEST_AGGREGATE_DB_WORKFLOW_ID,
  name: '★ Sample · Webhook Ingest, Nested Flatten & Category Aggregation',
  document: {
    id: SAMPLE_WEBHOOK_INGEST_AGGREGATE_DB_WORKFLOW_ID,
    name: '★ Sample · Webhook Ingest, Nested Flatten & Category Aggregation',
    description:
      'Simulates inbound webhook commerce events with nested item arrays. Unnests line items, validates prices, writes granular sales lines to SQLite, and aggregates category rollups in a downstream stage.',
    purpose:
      'Ingest simulated webhook event payloads with nested product arrays, flatten into granular line items, and aggregate category totals.',
    tags: ['sample', 'webhook', 'nested-json', 'aggregation', 'multi-stage', 'sqlite'],
    expectedResult:
      'Stage 1 unrolls nested item lines into 4 sales rows and writes them to wf_webhook_sales_lines; Stage 2 aggregates revenue totals by category into wf_sales_category_summaries and sales_category_summaries.csv.',
    origin: 'authored',
    triggers: [
      {
        id: 'manual',
        kind: 'manual',
        enabled: true,
        inputData: cloneRecords(SAMPLE_WEBHOOK_COMMERCE_ORDERS),
      },
    ],
    pipelines: [
      {
        id: 'ingest_and_flatten',
        name: '1. Ingest Webhook & Flatten Line Items',
        task: 'Flattens nested array payloads, computes margin, and stores line-item events.',
        pipes: [
          {
            id: 'webhook_inbound_stream',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Simulate nested webhook commerce order events with embedded items',
            config: {},
          },
          {
            id: 'flatten_nested_items',
            role: 'transform',
            type: 'transform.script',
            intent: 'Unnest line items array into flat relational row stream',
            config: {
              script: `const out = [];
for (const order of records) {
  const items = Array.isArray(order.items) ? order.items : [];
  for (const item of items) {
    const total_amount = Number(item.qty || 0) * Number(item.unit_price || 0);
    out.push({
      item_id: String(item.item_id),
      order_id: String(order.order_id),
      region: String(order.region),
      sku: String(item.sku),
      category: String(item.category),
      quantity: Number(item.qty || 0),
      unit_price: Number(item.unit_price || 0),
      total_amount,
      ingested_at: new Date().toISOString()
    });
  }
}
return out;`,
            },
          },
          {
            id: 'verify_sales_lines',
            role: 'transform',
            type: 'transform.verify',
            intent: 'Verify line items have positive quantity and amount',
            config: {
              rules: [
                { field: 'quantity', op: 'gt', value: 0 },
                { field: 'total_amount', op: 'gt', value: 0 },
              ],
              onFail: 'drop',
            },
          },
          {
            id: 'sink_granular_sales',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Insert flat line item sales rows to SQLite wf_webhook_sales_lines',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_webhook_sales_lines',
              // Named, so the verification verdict the step before adds is not written.
              columns: [
                'item_id',
                'order_id',
                'region',
                'sku',
                'category',
                'quantity',
                'unit_price',
                'total_amount',
                'ingested_at',
              ],
              upsertKey: 'item_id',
              createTableIfMissing: true,
            },
          },
        ],
        edges: [
          { from: 'webhook_inbound_stream', to: 'flatten_nested_items' },
          { from: 'flatten_nested_items', to: 'verify_sales_lines' },
          { from: 'verify_sales_lines', to: 'sink_granular_sales' },
        ],
      },
      {
        id: 'aggregate_categories',
        name: '2. Category Rollups & Export',
        task: 'Queries sales lines from SQLite, calculates category revenue totals, and upserts summary table.',
        pipes: [
          {
            id: 'query_sales_for_rollup',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Query granular sales records from SQLite',
            config: {
              dialect: 'sqlite',
              sql: 'SELECT category, quantity, total_amount FROM wf_webhook_sales_lines ORDER BY category ASC;',
            },
          },
          {
            id: 'compute_category_totals',
            role: 'transform',
            type: 'transform.script',
            intent: 'Aggregate revenue and quantity by category',
            config: {
              script: `const map = new Map();
for (const r of records) {
  const cat = String(r.category);
  const cur = map.get(cat) || { category: cat, total_items: 0, total_revenue: 0, line_count: 0 };
  cur.total_items += Number(r.quantity || 0);
  cur.total_revenue += Number(r.total_amount || 0);
  cur.line_count += 1;
  map.set(cat, cur);
}
return Array.from(map.values()).map(c => ({
  ...c,
  avg_line_amount: Number((c.total_revenue / (c.line_count || 1)).toFixed(2)),
  summarized_at: new Date().toISOString()
}));`,
            },
          },
          {
            id: 'sink_category_summary_db',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert category rollups into SQLite table wf_sales_category_summaries',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'wf_sales_category_summaries',
              upsertKey: 'category',
              createTableIfMissing: true,
            },
          },
          {
            id: 'export_category_summary_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export summary to sales_category_summaries.csv',
            config: {
              path: 'sales_category_summaries.csv',
              columns: ['category', 'total_items', 'total_revenue', 'line_count', 'avg_line_amount', 'summarized_at'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'query_sales_for_rollup', to: 'compute_category_totals' },
          { from: 'compute_category_totals', to: 'sink_category_summary_db' },
          { from: 'compute_category_totals', to: 'export_category_summary_csv' },
        ],
      },
    ],
    dependencies: [
      { from: 'ingest_and_flatten', to: 'aggregate_categories', on: 'success' },
    ],
  },
};

const MAPPED_DB_COMPOSITE_UPSERT: SampleWorkflow = {
  id: SAMPLE_MAPPED_DB_COMPOSITE_UPSERT_WORKFLOW_ID,
  name: '★ Sample · Mapped DB Insert with Composite Combination Keys',
  document: {
    id: SAMPLE_MAPPED_DB_COMPOSITE_UPSERT_WORKFLOW_ID,
    name: '★ Sample · Mapped DB Insert with Composite Combination Keys',
    description:
      'ETL side-by-side mapping pipe: maps incoming nested objects (org.tenant_code, user.sub, billing.balance_cents) into table columns with inline JS transformations (cents to dollars) and composite combination keys (tenant_id, user_id) with an upsert update condition.',
    purpose:
      'Demonstrate generic object to database table column mapping with composite combination keys and condition joins.',
    tags: ['sample', 'etl', 'mapping', 'composite-keys', 'upsert'],
    expectedResult:
      'Nested JSON records are mapped to wf_tenant_users table with cents converted to dollars and upserted by (tenant_id, user_id).',
    origin: 'authored',
    triggers: [
      {
        id: 'manual',
        kind: 'manual',
        enabled: true,
        inputData: cloneRecords(SAMPLE_TENANT_USERS_ETL),
      },
    ],
    pipelines: [
      {
        id: 'main',
        name: 'ETL Column Mapping',
        task: 'Map nested records to database table columns and upsert by combination keys',
        pipes: [
          {
            id: 'manual_trigger',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Emit nested tenant and user records from manual trigger',
            config: { triggerId: 'manual' },
          },
          {
            id: 'mapped_insert',
            role: 'sink',
            type: 'sink.db.mapped-insert',
            intent: 'Side-by-side mapped insert with composite combination keys (tenant_id, user_id)',
            config: {
              dialect: 'sqlite',
              mode: 'mapped',
              table: 'wf_tenant_users',
              upsertKey: ['tenant_id', 'user_id'],
              upsertKeys: ['tenant_id', 'user_id'],
              upsertCondition: 'EXCLUDED.updated_at >= target.updated_at',
              columnMapping: [
                { targetColumn: 'tenant_id', sourcePath: 'org.tenant_code', isKey: true },
                { targetColumn: 'user_id', sourcePath: 'user.sub', isKey: true },
                { targetColumn: 'full_name', sourcePath: 'user.full_name' },
                { targetColumn: 'email', sourcePath: 'user.email' },
                { targetColumn: 'balance_usd', sourcePath: 'billing.balance_cents', expression: 'value / 100', defaultValue: 0 },
                { targetColumn: 'status', sourcePath: 'metadata.status', defaultValue: 'pending' },
                { targetColumn: 'updated_at', sourcePath: 'metadata.last_modified' },
              ],
            },
          },
          {
            id: 'query_mapped_results',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Query the upserted table to verify mapped columns and calculated dollars',
            config: {
              dialect: 'sqlite',
              sql: 'SELECT tenant_id, user_id, full_name, email, balance_usd, status, updated_at FROM wf_tenant_users ORDER BY tenant_id, user_id;',
            },
          },
        ],
        edges: [
          { from: 'manual_trigger', to: 'mapped_insert', fromPort: 'out' },
          { from: 'mapped_insert', to: 'query_mapped_results', fromPort: 'out' },
        ],
      },
    ],
  },
};

const DBA_SCHEMA_HEALTH_AUDIT: SampleWorkflow = {
  id: SAMPLE_DBA_SCHEMA_HEALTH_AUDIT_WORKFLOW_ID,
  name: '★ Sample · DBA · Schema Health, Index & PK Audit',
  document: {
    id: SAMPLE_DBA_SCHEMA_HEALTH_AUDIT_WORKFLOW_ID,
    name: '★ Sample · DBA · Schema Health, Index & PK Audit',
    description:
      'Practical DBA catalog audit: inspects SQLite sqlite_master tables & indexes, flags tables missing a PRIMARY KEY or secondary index, routes warnings vs healthy objects, stores structured findings in dba_schema_findings, and exports dba_schema_audit_findings.csv.',
    purpose:
      'Audit database catalog health automatically to catch unindexed tables and missing primary keys before production growth.',
    tags: ['sample', 'dba', 'sql', 'audit', 'sqlite'],
    expectedResult:
      'Flags dba_audit_queue as missing PK/index (severity=warn), logs dba_accounts and dba_invoices in dba_schema_findings, and exports CSV findings.',
    origin: 'authored',
    triggers: [{ id: 'manual', kind: 'manual', enabled: true }],
    pipelines: [
      {
        id: 'audit',
        name: 'Catalog Audit',
        task: 'Inspect schema tables and indexes, flag risks, and save DBA audit findings',
        pipes: [
          {
            id: 'inspect_catalog',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Inspect SQLite catalog tables and indexes (pre-seeding demo DBA tables in scratch SQLite)',
            config: {
              dialect: 'sqlite',
              sql: `CREATE TABLE IF NOT EXISTS dba_accounts (
  account_id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dba_invoices (
  invoice_id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES dba_accounts(account_id),
  total_cents INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dba_invoices_account ON dba_invoices(account_id);
CREATE TABLE IF NOT EXISTS dba_audit_queue (
  event_id TEXT,
  payload TEXT,
  created_at TEXT
);
SELECT type, name, tbl_name, sql
FROM sqlite_master
WHERE type IN ('table', 'index') AND name NOT LIKE 'sqlite_%' AND tbl_name LIKE 'dba_%'
ORDER BY type, name;`,
            },
          },
          {
            id: 'evaluate_tables',
            role: 'transform',
            type: 'transform.script',
            intent: 'Evaluate each table for PRIMARY KEY and index coverage',
            config: {
              script: `const tables = records.filter((r) => r.type === 'table');
const indexesByTable = new Map();
for (const row of records) {
  if (row.type !== 'index') continue;
  indexesByTable.set(row.tbl_name, (indexesByTable.get(row.tbl_name) || 0) + 1);
}
return tables.map((t) => {
  const ddl = String(t.sql || '');
  const hasPk = /\\bPRIMARY\\s+KEY\\b/i.test(ddl);
  const indexCount = indexesByTable.get(t.name) || 0;
  const issues = [];
  if (!hasPk) issues.push('Missing PRIMARY KEY');
  if (indexCount === 0 && !hasPk) issues.push('No indexes defined');
  const severity = issues.length > 0 ? 'warn' : 'ok';
  return {
    table_name: String(t.name),
    has_primary_key: hasPk ? 1 : 0,
    index_count: indexCount,
    severity,
    finding: issues.length > 0 ? issues.join('; ') : 'Healthy: primary key / index present',
    audited_at: new Date().toISOString(),
  };
});`,
            },
          },
          {
            id: 'route_severity',
            role: 'transform',
            type: 'transform.condition',
            intent: 'Branch warning findings vs healthy tables',
            config: { field: 'severity', operator: 'equals', value: 'warn' },
          },
          {
            id: 'save_warnings',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Persist schema risk findings into dba_schema_findings',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'dba_schema_findings',
              upsertKey: 'table_name',
              createTableIfMissing: true,
            },
          },
          {
            id: 'save_healthy',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Persist healthy table checks into dba_schema_findings',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'dba_schema_findings',
              upsertKey: 'table_name',
              createTableIfMissing: true,
            },
          },
          {
            id: 'export_warnings_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export schema audit warnings to CSV for DBA review',
            config: {
              path: 'dba_schema_audit_findings.csv',
              columns: ['table_name', 'has_primary_key', 'index_count', 'severity', 'finding', 'audited_at'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'inspect_catalog', to: 'evaluate_tables', fromPort: 'out' },
          { from: 'evaluate_tables', to: 'route_severity', fromPort: 'out' },
          { from: 'route_severity', to: 'save_warnings', fromPort: 'true' },
          { from: 'save_warnings', to: 'export_warnings_csv', fromPort: 'out' },
          { from: 'route_severity', to: 'save_healthy', fromPort: 'false' },
        ],
      },
    ],
  },
};

const DBA_RETENTION_MAINTENANCE: SampleWorkflow = {
  id: SAMPLE_DBA_RETENTION_MAINTENANCE_WORKFLOW_ID,
  name: '★ Sample · DBA · Staged Archive, Retention Purge & ANALYZE',
  document: {
    id: SAMPLE_DBA_RETENTION_MAINTENANCE_WORKFLOW_ID,
    name: '★ Sample · DBA · Staged Archive, Retention Purge & ANALYZE',
    description:
      'Two-stage DBA retention job with dependency gating: Stage 1 archives aged rows older than 90 days into dba_session_events_archive and exports a backup CSV. Only after archiving succeeds does Stage 2 delete archived rows, run ANALYZE + PRAGMA optimize, and log post-purge row counts.',
    purpose:
      'Run archive-before-purge data retention safely so deletes never execute unless archiving succeeds first.',
    tags: ['sample', 'dba', 'sql', 'maintenance', 'retention', 'sqlite'],
    expectedResult:
      'Archives 2 expired events cleanly, deletes only archived IDs, executes ANALYZE + PRAGMA optimize, and logs active vs archived counts.',
    origin: 'authored',
    triggers: [{ id: 'manual', kind: 'manual', enabled: true }],
    dependencies: [
      { from: 'archive_before_purge', to: 'purge_and_analyze', on: 'success' },
    ],
    pipelines: [
      {
        id: 'archive_before_purge',
        name: '1. Archive Expired Rows',
        task: 'Identify aged rows, write to archive table, and export CSV backup',
        pipes: [
          {
            id: 'find_expired_events',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Query rows older than 2026-09-01 for cold archive',
            config: {
              dialect: 'sqlite',
              sql: `CREATE TABLE IF NOT EXISTS dba_session_events (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dba_session_events_archive (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  created_at TEXT NOT NULL,
  archived_at TEXT NOT NULL,
  archive_reason TEXT NOT NULL
);
INSERT OR REPLACE INTO dba_session_events (id, actor, action, created_at) VALUES
  ('evt-001', 'alice', 'login', '2026-06-15T10:00:00Z'),
  ('evt-002', 'bob', 'schema.diff', '2026-07-01T12:30:00Z'),
  ('evt-003', 'cara', 'workflow.run', '2026-11-20T09:15:00Z'),
  ('evt-004', 'dave', 'login', '2026-11-24T18:05:00Z');
SELECT id, actor, action, created_at
FROM dba_session_events
WHERE created_at < '2026-09-01T00:00:00Z'
ORDER BY id;`,
            },
          },
          {
            id: 'stamp_archive_metadata',
            role: 'transform',
            type: 'transform.script',
            intent: 'Add archive timestamp and retention policy reason',
            config: {
              script: `const archived_at = new Date().toISOString();
return records.map((r) => ({
  ...r,
  archived_at,
  archive_reason: 'retention-90d',
}));`,
            },
          },
          {
            id: 'write_archive_table',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert expired events into dba_session_events_archive',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'dba_session_events_archive',
              upsertKey: 'id',
              columns: ['id', 'actor', 'action', 'created_at', 'archived_at', 'archive_reason'],
            },
          },
          {
            id: 'export_archive_backup',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export archived retention rows to backup CSV',
            config: {
              path: 'dba_retention_archived.csv',
              columns: ['id', 'actor', 'action', 'created_at', 'archived_at', 'archive_reason'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'find_expired_events', to: 'stamp_archive_metadata', fromPort: 'out' },
          { from: 'stamp_archive_metadata', to: 'write_archive_table', fromPort: 'out' },
          { from: 'write_archive_table', to: 'export_archive_backup', fromPort: 'out' },
        ],
      },
      {
        id: 'purge_and_analyze',
        name: '2. Purge & Optimize',
        task: 'Delete archived rows, refresh planner stats, and log summary',
        pipes: [
          {
            id: 'delete_and_optimize',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Delete archived rows in transaction, run ANALYZE + PRAGMA optimize, and read post-purge counts',
            config: {
              dialect: 'sqlite',
              transaction: true,
              sql: `DELETE FROM dba_session_events
WHERE id IN (SELECT id FROM dba_session_events_archive);
ANALYZE;
PRAGMA optimize;
SELECT
  (SELECT COUNT(*) FROM dba_session_events) AS active_rows,
  (SELECT COUNT(*) FROM dba_session_events_archive) AS archived_rows;`,
            },
          },
          {
            id: 'format_maintenance_entry',
            role: 'transform',
            type: 'transform.script',
            intent: 'Tag maintenance execution timestamp and job key',
            config: {
              script: `return records.map((r) => ({
  run_tag: 'retention-90d-latest',
  active_rows: Number(r.active_rows || 0),
  archived_rows: Number(r.archived_rows || 0),
  completed_at: new Date().toISOString(),
}));`,
            },
          },
          {
            id: 'log_maintenance_summary',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Record maintenance telemetry into dba_maintenance_log',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'dba_maintenance_log',
              upsertKey: 'run_tag',
              createTableIfMissing: true,
            },
          },
        ],
        edges: [
          { from: 'delete_and_optimize', to: 'format_maintenance_entry', fromPort: 'out' },
          { from: 'format_maintenance_entry', to: 'log_maintenance_summary', fromPort: 'out' },
        ],
      },
    ],
  },
};

const DBA_QUARANTINE_RECONCILE: SampleWorkflow = {
  id: SAMPLE_DBA_QUARANTINE_RECONCILE_WORKFLOW_ID,
  name: '★ Sample · DBA · Data Quality Verify, Quarantine & Reconciliation',
  document: {
    id: SAMPLE_DBA_QUARANTINE_RECONCILE_WORKFLOW_ID,
    name: '★ Sample · DBA · Data Quality Verify, Quarantine & Reconciliation',
    description:
      'Production-safe staging ingestion for DBAs: reads staging rows via SQL, checks integrity constraints with transform.verify (account_code notEmpty, amount_cents >= 0, currency in USD/EUR/GBP), promotes valid rows to dba_clean_ledger + reconciles currency totals, and routes violations to dba_ledger_quarantine + CSV.',
    purpose:
      'Separate dirty staging records before promotion to production tables and maintain SQL reconciliation totals.',
    tags: ['sample', 'dba', 'sql', 'quality', 'verify', 'quarantine', 'sqlite'],
    expectedResult:
      'Promotes 3 valid ledger rows, reconciles USD/EUR totals, and quarantines 2 invalid rows with rejection reasons.',
    origin: 'authored',
    triggers: [{ id: 'manual', kind: 'manual', enabled: true }],
    pipelines: [
      {
        id: 'main',
        name: 'Verify, Promote & Reconcile',
        task: 'Verify staging constraints, promote clean rows, quarantine violations, and reconcile totals',
        pipes: [
          {
            id: 'read_staging_ledger',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Load staged ledger entries for constraint verification',
            config: {
              dialect: 'sqlite',
              sql: `CREATE TABLE IF NOT EXISTS dba_staging_ledger (
  entry_id TEXT PRIMARY KEY,
  account_code TEXT,
  currency TEXT,
  amount_cents INTEGER NOT NULL
);
INSERT OR REPLACE INTO dba_staging_ledger (entry_id, account_code, currency, amount_cents) VALUES
  ('LDG-101', 'ACC-1000', 'USD', 15000),
  ('LDG-102', 'ACC-2000', 'EUR', 8500),
  ('LDG-103', '', 'USD', 4200),
  ('LDG-104', 'ACC-3000', 'XXX', -500),
  ('LDG-105', 'ACC-1000', 'USD', 5000);
SELECT entry_id, account_code, currency, amount_cents
FROM dba_staging_ledger
ORDER BY entry_id;`,
            },
          },
          {
            id: 'verify_ledger_rules',
            role: 'transform',
            type: 'transform.verify',
            intent: 'Enforce non-empty account_code, non-negative amount_cents, and supported currency',
            config: {
              onInvalid: 'reject',
              minScore: 1,
              outputField: 'verification',
              rules: [
                { field: 'account_code', op: 'notEmpty', message: 'account_code is required' },
                { field: 'amount_cents', op: 'gte', value: 0, message: 'amount_cents must be >= 0' },
                { field: 'currency', op: 'oneOf', value: ['USD', 'EUR', 'GBP'], message: 'unsupported currency code' },
              ],
            },
          },
          {
            id: 'promote_clean_rows',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert verified rows into dba_clean_ledger',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'dba_clean_ledger',
              upsertKey: 'entry_id',
              columns: ['entry_id', 'account_code', 'currency', 'amount_cents'],
              createTableIfMissing: true,
            },
          },
          {
            id: 'reconcile_by_currency',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Compute per-currency row counts and posted balance sums after promotion',
            config: {
              dialect: 'sqlite',
              sql: `SELECT currency, COUNT(*) AS posted_entries, SUM(amount_cents) AS total_cents
FROM dba_clean_ledger
GROUP BY currency
ORDER BY currency;`,
            },
          },
          {
            id: 'export_reconcile_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Write currency reconciliation report to CSV',
            config: {
              path: 'dba_ledger_reconciliation.csv',
              columns: ['currency', 'posted_entries', 'total_cents'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
          {
            id: 'format_quarantine',
            role: 'transform',
            type: 'transform.script',
            intent: 'Flatten verification failure messages for quarantine logging',
            config: {
              script: `return records.map((r) => {
  const failures = (r.verification && Array.isArray(r.verification.failures))
    ? r.verification.failures.map((f) => f.message || f.field).join('; ')
    : 'validation failed';
  return {
    entry_id: String(r.entry_id),
    account_code: String(r.account_code ?? ''),
    currency: String(r.currency ?? ''),
    amount_cents: Number(r.amount_cents ?? 0),
    reason: failures,
    quarantined_at: new Date().toISOString(),
  };
});`,
            },
          },
          {
            id: 'sink_quarantine_table',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Store rejected rows in dba_ledger_quarantine',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'dba_ledger_quarantine',
              upsertKey: 'entry_id',
              createTableIfMissing: true,
            },
          },
          {
            id: 'export_quarantine_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export quarantined rows for DBA remediation',
            config: {
              path: 'dba_ledger_quarantine.csv',
              columns: ['entry_id', 'account_code', 'currency', 'amount_cents', 'reason', 'quarantined_at'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'read_staging_ledger', to: 'verify_ledger_rules', fromPort: 'out' },
          { from: 'verify_ledger_rules', to: 'promote_clean_rows', fromPort: 'out' },
          { from: 'promote_clean_rows', to: 'reconcile_by_currency', fromPort: 'out' },
          { from: 'reconcile_by_currency', to: 'export_reconcile_csv', fromPort: 'out' },
          { from: 'verify_ledger_rules', to: 'format_quarantine', fromPort: 'rejects' },
          { from: 'format_quarantine', to: 'sink_quarantine_table', fromPort: 'out' },
          { from: 'sink_quarantine_table', to: 'export_quarantine_csv', fromPort: 'out' },
        ],
      },
    ],
  },
};

const DBA_PII_REDACT_DEDUPE_AGGREGATE: SampleWorkflow = {
  id: SAMPLE_DBA_PII_REDACT_DEDUPE_AGGREGATE_WORKFLOW_ID,
  name: '★ Sample · DBA · PII Redaction, Deduplication & Aggregate Rollup',
  document: {
    id: SAMPLE_DBA_PII_REDACT_DEDUPE_AGGREGATE_WORKFLOW_ID,
    name: '★ Sample · DBA · PII Redaction, Deduplication & Aggregate Rollup',
    description:
      'Zero-code DBA data-sanitization and rollup pipeline using the built-in Deduplicate (transform.dedupe), Redact PII (transform.redact), and Aggregate (transform.aggregate) pipes: deduplicates customer payment events, masks PII emails/cards for safe staging copy, and computes regional revenue totals.',
    purpose:
      'Sanitize production PII for staging databases while deduplicating replay events and computing regional rollups without custom JS scripts.',
    tags: ['sample', 'dba', 'sql', 'pii', 'redact', 'dedupe', 'aggregate', 'sqlite'],
    expectedResult:
      'Deduplicates 5 raw rows into 4 unique rows (1 duplicate routed to rejects), masks email/card_last4 into dba_staging_customers, and aggregates regional totals into dba_region_metrics.',
    origin: 'authored',
    triggers: [{ id: 'manual', kind: 'manual', enabled: true }],
    pipelines: [
      {
        id: 'main',
        name: 'Dedupe, Redact PII & Aggregate',
        task: 'Deduplicate customer events, mask PII for staging, and aggregate regional metrics',
        pipes: [
          {
            id: 'read_raw_customer_events',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Load raw customer payment rows including a duplicate event and PII columns',
            config: {
              dialect: 'sqlite',
              sql: `CREATE TABLE IF NOT EXISTS dba_raw_customer_events (
  seq INTEGER PRIMARY KEY,
  customer_id TEXT NOT NULL,
  region TEXT NOT NULL,
  email TEXT NOT NULL,
  tax_id TEXT NOT NULL,
  amount_usd REAL NOT NULL
);
INSERT OR REPLACE INTO dba_raw_customer_events (seq, customer_id, region, email, tax_id, amount_usd) VALUES
  (1, 'CUST-10', 'US', 'alice@acme.example', 'SSN-990-1122', 120.0),
  (2, 'CUST-20', 'EU', 'bob@europa.example', 'VAT-445-8899', 80.0),
  (3, 'CUST-10', 'US', 'alice@acme.example', 'SSN-990-1122', 150.0),
  (4, 'CUST-30', 'US', 'carol@west.example', 'SSN-771-3344', 200.0),
  (5, 'CUST-40', 'EU', 'dan@nordic.example', 'VAT-118-2200', 110.0);
SELECT customer_id, region, email, tax_id, amount_usd
FROM dba_raw_customer_events
ORDER BY seq;`,
            },
          },
          {
            id: 'dedupe_customers',
            role: 'transform',
            type: 'transform.dedupe',
            intent: 'Keep latest row per customer_id and route superseded duplicates to rejects',
            config: {
              keys: ['customer_id'],
              keep: 'last',
            },
          },
          {
            id: 'redact_pii_columns',
            role: 'transform',
            type: 'transform.redact',
            intent: 'Mask customer email and tax_id before writing to staging table',
            config: {
              fields: ['email', 'tax_id'],
              strategy: 'mask',
            },
          },
          {
            id: 'write_sanitized_staging',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert PII-masked customer rows into dba_staging_customers',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'dba_staging_customers',
              upsertKey: 'customer_id',
              createTableIfMissing: true,
            },
          },
          {
            id: 'aggregate_by_region',
            role: 'transform',
            type: 'transform.aggregate',
            intent: 'Group deduplicated customers by region and compute customer_count, total_usd, and avg_usd',
            config: {
              groupBy: ['region'],
              metrics: [
                { fn: 'count', as: 'customer_count' },
                { fn: 'sum', field: 'amount_usd', as: 'total_usd' },
                { fn: 'avg', field: 'amount_usd', as: 'avg_usd' },
              ],
            },
          },
          {
            id: 'write_region_metrics',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert regional rollup metrics into dba_region_metrics',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'dba_region_metrics',
              upsertKey: 'region',
              createTableIfMissing: true,
            },
          },
          {
            id: 'export_duplicate_audit_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export superseded duplicate customer events to CSV',
            config: {
              path: 'dba_superseded_duplicates.csv',
              columns: ['customer_id', 'region', 'amount_usd'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'read_raw_customer_events', to: 'dedupe_customers', fromPort: 'out' },
          { from: 'dedupe_customers', to: 'redact_pii_columns', fromPort: 'out' },
          { from: 'redact_pii_columns', to: 'write_sanitized_staging', fromPort: 'out' },
          { from: 'dedupe_customers', to: 'aggregate_by_region', fromPort: 'out' },
          { from: 'aggregate_by_region', to: 'write_region_metrics', fromPort: 'out' },
          { from: 'dedupe_customers', to: 'export_duplicate_audit_csv', fromPort: 'rejects' },
        ],
      },
    ],
  },
};

const ELT_STAGED_SQL_WAREHOUSE: SampleWorkflow = {
  id: SAMPLE_ELT_STAGED_SQL_WAREHOUSE_WORKFLOW_ID,
  name: '★ Sample · ELT · Raw Staging Load & In-DB SQL Warehouse Transform',
  document: {
    id: SAMPLE_ELT_STAGED_SQL_WAREHOUSE_WORKFLOW_ID,
    name: '★ Sample · ELT · Raw Staging Load & In-DB SQL Warehouse Transform',
    description:
      'Two-stage ELT edge-case pipeline: Stage 1 extracts uncleaned raw events (padded whitespace, mixed-case currencies, stringified decimals, SQL quotes, Unicode, and a corrupt negative/blank-email row) and loads them as-is into elt_raw_events + CSV. Stage 2 runs an all-or-nothing in-DB SQL transformation that quarantines invalid rows into elt_quarantine_events, normalizes customer dimensions into elt_dim_customers, aggregates net revenue in elt_fact_orders, and verifies warehouse output.',
    purpose:
      'Demonstrate true ELT (Extract → Load raw staging → In-database SQL transform with transactional quarantine and dimension/fact upserts).',
    tags: ['sample', 'dba', 'sql', 'elt', 'warehouse', 'quarantine', 'sqlite'],
    expectedResult:
      'Loads 4 raw events into elt_raw_events, quarantines 1 corrupt event in SQL, normalizes 2 customer dimensions, and verifies 2 aggregated warehouse order rows.',
    origin: 'authored',
    triggers: [
      {
        id: 'manual',
        kind: 'manual',
        enabled: true,
        inputData: cloneRecords(SAMPLE_ELT_RAW_EVENTS),
      },
    ],
    dependencies: [
      { from: 'extract_and_load_raw', to: 'in_db_sql_elt_transform', on: 'success' },
    ],
    pipelines: [
      {
        id: 'extract_and_load_raw',
        name: '1. Extract & Load Raw Landing',
        task: 'Load raw uncleaned payload records into elt_raw_events and raw landing CSV',
        pipes: [
          {
            id: 'read_raw_trigger',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Read raw uncleaned events from manual trigger',
            config: { triggerId: 'manual' },
          },
          {
            id: 'load_raw_staging_table',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Load raw events untouched into elt_raw_events staging table',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'elt_raw_events',
              upsertKey: 'raw_event_id',
              columns: [
                'raw_event_id',
                'customer_email',
                'customer_name',
                'currency_code',
                'gross_amount_text',
                'discount_text',
                'event_status',
              ],
            },
          },
          {
            id: 'archive_raw_landing_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Write raw landing snapshot to CSV before in-DB SQL transformation',
            config: {
              path: 'elt_raw_landing.csv',
              columns: [
                'raw_event_id',
                'customer_email',
                'customer_name',
                'currency_code',
                'gross_amount_text',
                'discount_text',
                'event_status',
              ],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'read_raw_trigger', to: 'load_raw_staging_table', fromPort: 'out' },
          { from: 'load_raw_staging_table', to: 'archive_raw_landing_csv', fromPort: 'out' },
        ],
      },
      {
        id: 'in_db_sql_elt_transform',
        name: '2. In-DB SQL Warehouse Transform',
        task: 'Quarantine bad rows in SQL, build dimension/fact tables, and verify warehouse invariants',
        pipes: [
          {
            id: 'run_sql_elt_model',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Run transactional in-DB SQL ELT: quarantine invalid rows, upsert customer dim, and aggregate order facts',
            config: {
              dialect: 'sqlite',
              transaction: true,
              sql: `CREATE TABLE IF NOT EXISTS elt_quarantine_events (
  raw_event_id TEXT PRIMARY KEY,
  raw_email TEXT,
  gross_amount_text TEXT,
  reject_reason TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS elt_dim_customers (
  customer_email TEXT PRIMARY KEY,
  customer_name TEXT NOT NULL,
  currency_code TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS elt_fact_orders (
  customer_email TEXT PRIMARY KEY,
  customer_name TEXT NOT NULL,
  currency_code TEXT NOT NULL,
  order_count INTEGER NOT NULL,
  net_amount_usd REAL NOT NULL
);
DELETE FROM elt_quarantine_events;
INSERT INTO elt_quarantine_events (raw_event_id, raw_email, gross_amount_text, reject_reason)
SELECT
  raw_event_id,
  customer_email,
  gross_amount_text,
  CASE
    WHEN TRIM(COALESCE(customer_email, '')) = '' THEN 'missing customer_email'
    WHEN CAST(gross_amount_text AS REAL) < 0 THEN 'negative gross_amount'
    ELSE 'non-completed status'
  END
FROM elt_raw_events
WHERE TRIM(COALESCE(customer_email, '')) = ''
   OR CAST(gross_amount_text AS REAL) < 0
   OR LOWER(TRIM(event_status)) <> 'completed';

INSERT OR REPLACE INTO elt_dim_customers (customer_email, customer_name, currency_code)
SELECT
  LOWER(TRIM(customer_email)) AS customer_email,
  TRIM(customer_name) AS customer_name,
  UPPER(TRIM(currency_code)) AS currency_code
FROM elt_raw_events
WHERE raw_event_id NOT IN (SELECT raw_event_id FROM elt_quarantine_events);

DELETE FROM elt_fact_orders;
INSERT INTO elt_fact_orders (customer_email, customer_name, currency_code, order_count, net_amount_usd)
SELECT
  LOWER(TRIM(r.customer_email)) AS customer_email,
  MAX(TRIM(r.customer_name)) AS customer_name,
  UPPER(TRIM(r.currency_code)) AS currency_code,
  COUNT(*) AS order_count,
  ROUND(SUM(CAST(r.gross_amount_text AS REAL) - CAST(COALESCE(r.discount_text, '0') AS REAL)), 2) AS net_amount_usd
FROM elt_raw_events r
WHERE r.raw_event_id NOT IN (SELECT raw_event_id FROM elt_quarantine_events)
GROUP BY LOWER(TRIM(r.customer_email)), UPPER(TRIM(r.currency_code));

SELECT customer_email, customer_name, currency_code, order_count, net_amount_usd
FROM elt_fact_orders
ORDER BY customer_email;`,
            },
          },
          {
            id: 'verify_warehouse_facts',
            role: 'transform',
            type: 'transform.verify',
            intent: 'Assert transformed warehouse facts have valid email and non-negative net revenue',
            config: {
              onInvalid: 'fail',
              rules: [
                { field: 'customer_email', op: 'notEmpty', message: 'warehouse customer_email must not be empty' },
                { field: 'net_amount_usd', op: 'gte', value: 0, message: 'warehouse net_amount_usd must be >= 0' },
                { field: 'order_count', op: 'gt', value: 0, message: 'warehouse order_count must be > 0' },
              ],
            },
          },
          {
            id: 'export_warehouse_facts_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export verified ELT warehouse fact table to CSV',
            config: {
              path: 'elt_warehouse_facts.csv',
              columns: ['customer_email', 'customer_name', 'currency_code', 'order_count', 'net_amount_usd'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'run_sql_elt_model', to: 'verify_warehouse_facts', fromPort: 'out' },
          { from: 'verify_warehouse_facts', to: 'export_warehouse_facts_csv', fromPort: 'out' },
        ],
      },
    ],
  },
};

const CROSS_DIALECT_DATA_MIGRATION: SampleWorkflow = {
  id: SAMPLE_CROSS_DIALECT_DATA_MIGRATION_WORKFLOW_ID,
  name: '★ Sample · Cross-Dialect Data Migration · Legacy Types, Composite Upsert & Audit',
  document: {
    id: SAMPLE_CROSS_DIALECT_DATA_MIGRATION_WORKFLOW_ID,
    name: '★ Sample · Cross-Dialect Data Migration · Legacy Types, Composite Upsert & Audit',
    description:
      'Simulates migrating legacy ERP customer records across SQL dialects with incompatible column conventions: extracts integer booleans (1/0), cent-based integer balances, NULL phone numbers, Unicode strings, and duplicate composite keys; deduplicates on (tenant_code, legacy_acct_no), masks tax IDs, maps and normalizes types into target_crm_accounts via Mapped DB insert with composite upsertKeys, and reconciles source vs target row counts.',
    purpose:
      'Migrate and reconcile data across dialects with type coercion (cents → decimal, 0/1 → boolean text, trim/lowercase), composite key deduplication, PII masking, and post-load audit.',
    tags: ['sample', 'dba', 'sql', 'migration', 'cross-dialect', 'etl', 'upsert', 'sqlite'],
    expectedResult:
      'Deduplicates 5 legacy ERP rows to 4 unique composite keys, masks tax_id, upserts normalized rows into target_crm_accounts, and logs 100% reconciliation match.',
    origin: 'authored',
    triggers: [{ id: 'manual', kind: 'manual', enabled: true }],
    dependencies: [
      { from: 'extract_transform_load_target', to: 'reconcile_migration_counts', on: 'success' },
    ],
    pipelines: [
      {
        id: 'extract_transform_load_target',
        name: '1. Extract Legacy, Normalize Types & Composite Upsert',
        task: 'Read legacy ERP rows, dedupe composite keys, mask tax_id, and mapped-upsert into target CRM schema',
        pipes: [
          {
            id: 'extract_legacy_erp',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Extract legacy ERP rows with integer booleans, cent balances, nulls, and duplicate composite keys',
            config: {
              dialect: 'sqlite',
              sql: `CREATE TABLE IF NOT EXISTS legacy_erp_customers (
  row_seq INTEGER PRIMARY KEY,
  tenant_code TEXT NOT NULL,
  legacy_acct_no TEXT NOT NULL,
  full_name TEXT NOT NULL,
  raw_email TEXT NOT NULL,
  tax_id TEXT NOT NULL,
  balance_cents INTEGER NOT NULL,
  is_active_int INTEGER NOT NULL,
  phone_nullable TEXT
);
INSERT OR REPLACE INTO legacy_erp_customers (
  row_seq, tenant_code, legacy_acct_no, full_name, raw_email, tax_id, balance_cents, is_active_int, phone_nullable
) VALUES
  (1, 'TNT-US', 'ACCT-100', '  Sørina Åström — 北极  ', '  SORINA@Astrom.Example ', 'TIN-880-1111', 125050, 1, NULL),
  (2, 'TNT-EU', 'ACCT-200', 'Liam O''Connor', 'liam@dublin.example', 'VAT-552-9999', 42000, 1, '+353-1-555-0199'),
  (3, 'TNT-US', 'ACCT-100', '  Sørina Åström — 北极  ', '  SORINA@Astrom.Example ', 'TIN-880-1111', 150075, 1, '+1-415-555-0100'),
  (4, 'TNT-APAC', 'ACCT-300', 'Kenji Takahashi', 'kenji@tokyo.example', 'JPT-301-4422', 0, 0, NULL),
  (5, 'TNT-EU', 'ACCT-400', 'Elena Rostova', 'elena@berlin.example', 'VAT-719-3321', 8999, 1, NULL);
SELECT
  row_seq,
  tenant_code,
  legacy_acct_no,
  full_name,
  raw_email,
  tax_id,
  balance_cents,
  is_active_int,
  phone_nullable
FROM legacy_erp_customers
ORDER BY row_seq;`,
            },
          },
          {
            id: 'dedupe_composite_key',
            role: 'transform',
            type: 'transform.dedupe',
            intent: 'Keep latest row per composite (tenant_code, legacy_acct_no) and route superseded rows to rejects',
            config: {
              keys: ['tenant_code', 'legacy_acct_no'],
              keep: 'last',
            },
          },
          {
            id: 'redact_legacy_tax_id',
            role: 'transform',
            type: 'transform.redact',
            intent: 'Mask tax_id during cross-dialect migration',
            config: {
              fields: ['tax_id'],
              strategy: 'mask',
            },
          },
          {
            id: 'mapped_upsert_target_crm',
            role: 'sink',
            type: 'sink.db.mapped-insert',
            intent: 'Map legacy columns, coerce cents/booleans/null defaults, and composite-upsert into target_crm_accounts',
            config: {
              dialect: 'sqlite',
              mode: 'mapped',
              table: 'target_crm_accounts',
              upsertKeys: ['tenant_id', 'account_no'],
              columnMapping: [
                { targetColumn: 'tenant_id', sourcePath: 'tenant_code', isKey: true },
                { targetColumn: 'account_no', sourcePath: 'legacy_acct_no', isKey: true },
                { targetColumn: 'customer_name', sourcePath: 'full_name', expression: 'String(value).trim()' },
                { targetColumn: 'email', sourcePath: 'raw_email', expression: 'String(value).trim().toLowerCase()' },
                { targetColumn: 'tax_id_masked', sourcePath: 'tax_id' },
                { targetColumn: 'balance_usd', sourcePath: 'balance_cents', expression: 'Number(value) / 100', defaultValue: 0 },
                {
                  targetColumn: 'active_status',
                  sourcePath: 'is_active_int',
                  expression: "Number(value) === 1 ? 'active' : 'inactive'",
                },
                { targetColumn: 'phone', sourcePath: 'phone_nullable', defaultValue: 'N/A' },
              ],
            },
          },
          {
            id: 'export_superseded_duplicates',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export superseded legacy duplicate rows to CSV',
            config: {
              path: 'cross_dialect_superseded.csv',
              columns: ['row_seq', 'tenant_code', 'legacy_acct_no', 'balance_cents'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'extract_legacy_erp', to: 'dedupe_composite_key', fromPort: 'out' },
          { from: 'dedupe_composite_key', to: 'redact_legacy_tax_id', fromPort: 'out' },
          { from: 'redact_legacy_tax_id', to: 'mapped_upsert_target_crm', fromPort: 'out' },
          { from: 'dedupe_composite_key', to: 'export_superseded_duplicates', fromPort: 'rejects' },
        ],
      },
      {
        id: 'reconcile_migration_counts',
        name: '2. Reconcile Source vs Target Parity',
        task: 'Verify target row count and balance sum match deduplicated source keys',
        pipes: [
          {
            id: 'query_migration_parity',
            role: 'source',
            type: 'source.db.sql',
            intent: 'Compare distinct composite keys in legacy_erp_customers against migrated rows in target_crm_accounts',
            config: {
              dialect: 'sqlite',
              sql: `SELECT
  'legacy_erp_to_target_crm' AS migration_job,
  (SELECT COUNT(DISTINCT tenant_code || '::' || legacy_acct_no) FROM legacy_erp_customers) AS source_distinct_keys,
  (SELECT COUNT(*) FROM target_crm_accounts) AS target_migrated_rows,
  (SELECT ROUND(SUM(balance_usd), 2) FROM target_crm_accounts) AS target_total_balance_usd,
  CASE
    WHEN (SELECT COUNT(DISTINCT tenant_code || '::' || legacy_acct_no) FROM legacy_erp_customers) =
         (SELECT COUNT(*) FROM target_crm_accounts)
    THEN 'MATCHED'
    ELSE 'MISMATCH'
  END AS parity_status;`,
            },
          },
          {
            id: 'verify_parity_matched',
            role: 'transform',
            type: 'transform.verify',
            intent: 'Ensure source distinct key count equals target migrated row count',
            config: {
              onInvalid: 'fail',
              rules: [
                { field: 'parity_status', op: 'equals', value: 'MATCHED', message: 'Source and target row counts diverged' },
                { field: 'target_migrated_rows', op: 'equals', value: 4, message: 'Expected 4 unique migrated accounts' },
              ],
            },
          },
          {
            id: 'record_migration_audit',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Persist cross-dialect data migration parity audit row',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'cross_dialect_migration_audit',
              upsertKey: 'migration_job',
              columns: [
                'migration_job',
                'source_distinct_keys',
                'target_migrated_rows',
                'target_total_balance_usd',
                'parity_status',
              ],
            },
          },
          {
            id: 'export_migration_report_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Export cross-dialect migration reconciliation report to CSV',
            config: {
              path: 'cross_dialect_migration_report.csv',
              columns: [
                'migration_job',
                'source_distinct_keys',
                'target_migrated_rows',
                'target_total_balance_usd',
                'parity_status',
              ],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'query_migration_parity', to: 'verify_parity_matched', fromPort: 'out' },
          { from: 'verify_parity_matched', to: 'record_migration_audit', fromPort: 'out' },
          { from: 'record_migration_audit', to: 'export_migration_report_csv', fromPort: 'out' },
        ],
      },
    ],
  },
};

const FILE_SOURCES_CSV_DELIMITED_ELT: SampleWorkflow = {
  id: SAMPLE_FILE_SOURCES_CSV_DELIMITED_ELT_WORKFLOW_ID,
  name: '★ Sample · File Sources · Multi-Delimiter CSV/Text Ingest, Schema Rules & Rejects',
  document: {
    id: SAMPLE_FILE_SOURCES_CSV_DELIMITED_ELT_WORKFLOW_ID,
    name: '★ Sample · File Sources · Multi-Delimiter CSV/Text Ingest, Schema Rules & Rejects',
    description:
      'End-to-end File Sources & ELT pipeline: Stage 1 writes both a standard RFC 4180 CSV file (with commas, quotes, and formula-escaped cells) and a pipe-delimited (|) text file into the workflow files directory. Stage 2 reads the CSV via source.file.csv and the pipe-delimited file via source.file.text (with typed column rules), dead-letters invalid negative weights to file_ingest_rejects.csv, loads valid shipments into SQLite, and aggregates carrier tonnage.',
    purpose:
      'Test and demonstrate CSV file (source.file.csv) and Text file (source.file.text) ingestion with custom delimiters, type conversion, dead-letter rejects, and database loading.',
    tags: ['sample', 'dba', 'file', 'csv', 'text', 'elt', 'sqlite'],
    expectedResult:
      'Ingests 4 shipment rows from CSV and pipe-delimited files, quarantines 1 negative-weight row, loads 3 clean shipments into file_ingested_shipments, and aggregates carrier totals.',
    origin: 'authored',
    triggers: [
      {
        id: 'manual',
        kind: 'manual',
        enabled: true,
        inputData: cloneRecords(SAMPLE_FILE_SOURCE_SHIPMENTS),
      },
    ],
    dependencies: [
      { from: 'stage_inbound_files', to: 'ingest_csv_and_text_files', on: 'success' },
    ],
    pipelines: [
      {
        id: 'stage_inbound_files',
        name: '1. Stage Inbound CSV & Pipe-Delimited Files',
        task: 'Write RFC 4180 CSV and pipe-delimited text feeds for file source ingestion',
        pipes: [
          {
            id: 'trigger_shipments',
            role: 'source',
            type: 'source.trigger.manual',
            intent: 'Read sample shipment rows from manual trigger',
            config: { triggerId: 'manual' },
          },
          {
            id: 'write_inbound_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Write comma-delimited RFC 4180 CSV feed with quoted fields and formula escaping',
            config: {
              path: 'inbound_shipments_feed.csv',
              columns: ['shipment_id', 'carrier', 'origin_hub', 'weight_kg', 'handling_note'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
              escapeFormulas: true,
            },
          },
          {
            id: 'write_inbound_pipe_txt',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Write pipe-delimited (|) text feed for source.file.text ingestion',
            config: {
              path: 'inbound_pipe_inventory.txt',
              columns: ['shipment_id', 'origin_hub', 'weight_kg'],
              delimiter: '|',
              header: true,
              mode: 'overwrite',
            },
          },
        ],
        edges: [
          { from: 'trigger_shipments', to: 'write_inbound_csv', fromPort: 'out' },
          { from: 'trigger_shipments', to: 'write_inbound_pipe_txt', fromPort: 'out' },
        ],
      },
      {
        id: 'ingest_csv_and_text_files',
        name: '2. Read CSV & Pipe Text Sources, Verify & Load DB',
        task: 'Read staged CSV and pipe-delimited files, dead-letter invalid rows, load SQLite, and aggregate by carrier',
        pipes: [
          {
            id: 'read_csv_feed',
            role: 'source',
            type: 'source.file.csv',
            intent: 'Read inbound_shipments_feed.csv via CSV file source pipe',
            config: {
              path: 'inbound_shipments_feed.csv',
              delimiter: ',',
              skipLines: 0,
            },
          },
          {
            id: 'coerce_csv_types',
            role: 'transform',
            type: 'transform.script',
            intent: 'Convert CSV weight_kg string to number and normalize hub code',
            config: {
              script: `return records.map((r) => ({
  shipment_id: String(r.shipment_id ?? '').trim(),
  carrier: String(r.carrier ?? '').trim(),
  origin_hub: String(r.origin_hub ?? '').trim().toUpperCase(),
  weight_kg: Number(r.weight_kg ?? 0),
  handling_note: String(r.handling_note ?? ''),
}));`,
            },
          },
          {
            id: 'verify_shipment_weight',
            role: 'transform',
            type: 'transform.verify',
            intent: 'Reject shipments with non-positive weight_kg or missing shipment_id',
            config: {
              onInvalid: 'reject',
              rules: [
                { field: 'shipment_id', op: 'notEmpty', message: 'shipment_id is required' },
                { field: 'weight_kg', op: 'gt', value: 0, message: 'weight_kg must be > 0' },
              ],
            },
          },
          {
            id: 'load_valid_shipments_db',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert valid file-ingested shipments into file_ingested_shipments table',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'file_ingested_shipments',
              upsertKey: 'shipment_id',
              columns: ['shipment_id', 'carrier', 'origin_hub', 'weight_kg', 'handling_note'],
            },
          },
          {
            id: 'aggregate_carrier_tonnage',
            role: 'transform',
            type: 'transform.aggregate',
            intent: 'Group valid shipments by carrier and compute total_shipments and total_weight_kg',
            config: {
              groupBy: ['carrier'],
              metrics: [
                { fn: 'count', as: 'total_shipments' },
                { fn: 'sum', field: 'weight_kg', as: 'total_weight_kg' },
              ],
            },
          },
          {
            id: 'save_carrier_summary_db',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert carrier summary metrics into file_carrier_summary',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'file_carrier_summary',
              upsertKey: 'carrier',
              columns: ['carrier', 'total_shipments', 'total_weight_kg'],
            },
          },
          {
            id: 'export_file_rejects_csv',
            role: 'sink',
            type: 'sink.file.delimited',
            intent: 'Write rejected negative-weight file rows to file_ingest_rejects.csv',
            config: {
              path: 'file_ingest_rejects.csv',
              columns: ['shipment_id', 'carrier', 'origin_hub', 'weight_kg', 'handling_note'],
              delimiter: ',',
              header: true,
              mode: 'overwrite',
            },
          },
          {
            id: 'read_pipe_delimited_txt',
            role: 'source',
            type: 'source.file.text',
            intent: 'Read inbound_pipe_inventory.txt via Text file source pipe with pipe (|) delimiter and numeric rule',
            config: {
              path: 'inbound_pipe_inventory.txt',
              format: 'delimited',
              delimiters: ['|'],
              header: 'skip',
              fields: ['shipment_id', 'origin_hub', 'weight_kg'],
              rules: [
                { name: 'shipment_id', type: 'string', required: true },
                { name: 'origin_hub', type: 'string', required: true },
                { name: 'weight_kg', type: 'number', required: true },
              ],
            },
          },
          {
            id: 'save_pipe_inventory_db',
            role: 'sink',
            type: 'sink.db.sql',
            intent: 'Upsert pipe-delimited inventory records into file_pipe_inventory',
            config: {
              dialect: 'sqlite',
              mode: 'insert',
              table: 'file_pipe_inventory',
              upsertKey: 'shipment_id',
              columns: ['shipment_id', 'origin_hub', 'weight_kg'],
            },
          },
        ],
        edges: [
          { from: 'read_csv_feed', to: 'coerce_csv_types', fromPort: 'out' },
          { from: 'coerce_csv_types', to: 'verify_shipment_weight', fromPort: 'out' },
          { from: 'verify_shipment_weight', to: 'load_valid_shipments_db', fromPort: 'out' },
          { from: 'verify_shipment_weight', to: 'aggregate_carrier_tonnage', fromPort: 'out' },
          { from: 'aggregate_carrier_tonnage', to: 'save_carrier_summary_db', fromPort: 'out' },
          { from: 'verify_shipment_weight', to: 'export_file_rejects_csv', fromPort: 'rejects' },
          { from: 'read_pipe_delimited_txt', to: 'save_pipe_inventory_db', fromPort: 'out' },
        ],
      },
    ],
  },
};

export const WORKFLOW_SAMPLES: SampleWorkflow[] = [
  HELLO,
  ORDERS,
  REGIONS,
  SQL_CRUD,
  CITIES_POSTGRES,
  API_ENRICH_MULTI_DB,
  FILE_CSV_MULTI_PIPELINE,
  MULTI_API_FANOUT,
  CROSS_DB_ETL_SPLIT,
  MULTI_API_MERGE_TO_DB,
  LINEAR_API_FAILFAST_DB,
  MULTI_DB_ETL_CONSOLIDATE,
  PARTIAL_FAILURE_RECOVERY,
  DEDUPE_NULLS_QUARANTINE_ETL,
  EMPTY_BATCH_AND_LOOP_EDGE,
  CDC_WATERMARK_INCREMENTAL_SYNC,
  WEBHOOK_INGEST_AGGREGATE_DB,
  MAPPED_DB_COMPOSITE_UPSERT,
  DBA_SCHEMA_HEALTH_AUDIT,
  DBA_RETENTION_MAINTENANCE,
  DBA_QUARANTINE_RECONCILE,
  DBA_PII_REDACT_DEDUPE_AGGREGATE,
  ELT_STAGED_SQL_WAREHOUSE,
  CROSS_DIALECT_DATA_MIGRATION,
  FILE_SOURCES_CSV_DELIMITED_ELT,
];

export function sampleWorkflowIds(): string[] {
  return WORKFLOW_SAMPLES.map((sample) => sample.id);
}

export function sampleForCanvas(): SampleWorkflow {
  return WORKFLOW_SAMPLES.find((sample) => sample.id === SAMPLE_CANVAS_ID) ?? WORKFLOW_SAMPLES[0]!;
}

export function samplesAlreadyInstalled(existingIds: Iterable<string>): boolean {
  const have = new Set(existingIds);
  return WORKFLOW_SAMPLES.every((sample) => have.has(sample.id));
}

/** PUT each sample. Re-install updates the same ids in place. */
export async function saveSampleWorkflows(
  save: (id: string, document: unknown) => Promise<unknown>,
): Promise<string[]> {
  const ids: string[] = [];
  for (const sample of WORKFLOW_SAMPLES) {
    await save(sample.id, sample.document);
    ids.push(sample.id);
  }
  return ids;
}
