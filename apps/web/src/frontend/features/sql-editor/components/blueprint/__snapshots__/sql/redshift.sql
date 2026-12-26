-- ## add column
ALTER TABLE orders ADD COLUMN nickname varchar(255);

-- ## add column with default, NOT NULL and UNIQUE
ALTER TABLE orders ADD COLUMN qty integer DEFAULT 0 NOT NULL UNIQUE;

-- ## add auto-increment column
ALTER TABLE orders ADD COLUMN seq bigint IDENTITY(0,1) NOT NULL;

-- ## drop column
ALTER TABLE orders DROP COLUMN note;

-- ## alter column type, nullability and default
-- review: Redshift does not support ALTER COLUMN type changes in-place.
-- To change orders.status to varchar(80): recreate the table or add a new column and backfill.
ALTER TABLE orders ALTER COLUMN status SET DEFAULT 'open';

-- ## rename a column added in this session
ALTER TABLE orders ADD COLUMN renamed varchar(255);

-- ## composite primary key, reordered
ALTER TABLE orders DROP CONSTRAINT orders_pkey;
ALTER TABLE orders ADD CONSTRAINT orders_pkey PRIMARY KEY (customer_id, id);

-- ## remove primary key
ALTER TABLE orders DROP CONSTRAINT orders_pkey;

-- ## add index
(nothing)

-- ## add unique filtered index
(nothing)

-- ## drop index and unique constraint
(nothing)

-- ## replace an existing index
(nothing)

-- ## add foreign key with actions
ALTER TABLE orders ADD CONSTRAINT fk_orders_id FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE ON UPDATE SET NULL;

-- ## drop foreign key
ALTER TABLE orders DROP CONSTRAINT fk_orders_customer;

-- ## add trigger
CREATE TRIGGER trg_orders_before_insert BEFORE INSERT ON orders
FOR EACH ROW
BEGIN SELECT 1; END;

-- ## drop trigger
DROP TRIGGER IF EXISTS trg_orders_audit ON orders;

-- ## create table with key, foreign key, index and trigger
CREATE TABLE IF NOT EXISTS shipments (
  id integer NOT NULL,
  order_id integer,
  PRIMARY KEY (id)
);
ALTER TABLE shipments ADD CONSTRAINT fk_shipments_id FOREIGN KEY (order_id) REFERENCES orders (id);
CREATE TRIGGER trg_shipments_before_insert BEFORE INSERT ON shipments
FOR EACH ROW
BEGIN SELECT 1; END;

-- ## drop table
DROP TABLE IF EXISTS orders;
