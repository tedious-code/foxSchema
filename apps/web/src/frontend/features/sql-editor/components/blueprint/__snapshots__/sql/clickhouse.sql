-- ## add column
ALTER TABLE orders ADD COLUMN nickname Nullable(FixedString(1));

-- ## add column with default, NOT NULL and UNIQUE
ALTER TABLE orders ADD COLUMN qty integer;

-- ## add auto-increment column
ALTER TABLE orders ADD COLUMN seq bigint;

-- ## drop column
ALTER TABLE orders DROP COLUMN note;

-- ## alter column type, nullability and default
-- review: orders.status: ClickHouse cannot convert Nullable(varchar(80)) to varchar(80) while the column holds NULLs (the mutation fails and blocks the table). Fill them first — ALTER TABLE orders UPDATE status = <value> WHERE status IS NULL — wait for the mutation to finish, then run ALTER TABLE orders MODIFY COLUMN status varchar(80).
ALTER TABLE orders MODIFY COLUMN status DEFAULT 'open';

-- ## rename a column added in this session
ALTER TABLE orders ADD COLUMN renamed Nullable(FixedString(1));

-- ## composite primary key, reordered
-- review: orders: ClickHouse PRIMARY KEY is part of the ENGINE clause and cannot be altered in place. Recreate the table to change the key.
-- review: orders: ClickHouse PRIMARY KEY is part of the ENGINE clause and cannot be altered in place. Recreate the table to change the key.

-- ## remove primary key
-- review: orders: ClickHouse PRIMARY KEY is part of the ENGINE clause and cannot be altered in place. Recreate the table to change the key.

-- ## add index
(nothing)

-- ## add unique filtered index
(nothing)

-- ## drop index and unique constraint
(nothing)

-- ## replace an existing index
(nothing)

-- ## add foreign key with actions
(nothing)

-- ## drop foreign key
ALTER TABLE orders DROP CONSTRAINT IF EXISTS fk_orders_customer;

-- ## add trigger
-- review: ClickHouse trigger support is limited — review before running

-- ## drop trigger
DROP TRIGGER IF EXISTS trg_orders_audit;

-- ## create table with key, foreign key, index and trigger
CREATE TABLE IF NOT EXISTS shipments (
  id integer,
  order_id Nullable(integer)
) ENGINE = MergeTree ORDER BY id;
-- review: ClickHouse trigger support is limited — review before running

-- ## drop table
DROP TABLE IF EXISTS orders;
