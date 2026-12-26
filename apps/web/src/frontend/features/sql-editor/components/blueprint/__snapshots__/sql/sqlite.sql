-- ## add column
ALTER TABLE orders ADD COLUMN nickname VARCHAR(255);

-- ## add column with default, NOT NULL and UNIQUE
ALTER TABLE orders ADD COLUMN qty integer DEFAULT 0 NOT NULL UNIQUE;

-- ## add auto-increment column
ALTER TABLE orders ADD COLUMN seq bigint NOT NULL;

-- ## drop column
ALTER TABLE orders DROP COLUMN note;

-- ## alter column type, nullability and default
-- review: SQLite cannot change a column type or nullability in-place.
-- Recreate orders to apply: status varchar(80) NOT NULL
-- review: status: SQLite cannot change a column default in place — recreate orders to apply it

-- ## rename a column added in this session
ALTER TABLE orders ADD COLUMN renamed VARCHAR(255);

-- ## composite primary key, reordered
-- SQLite: recreate orders to change primary key
ALTER TABLE orders ADD CONSTRAINT orders_pkey PRIMARY KEY (customer_id, id);

-- ## remove primary key
-- SQLite: recreate orders to change primary key

-- ## add index
CREATE INDEX ix_new ON orders (customer_id DESC, id ASC);

-- ## add unique filtered index
CREATE UNIQUE INDEX ux_new ON orders (id ASC) WHERE id > 0;

-- ## drop index and unique constraint
DROP INDEX IF EXISTS ix_orders_status;
DROP INDEX IF EXISTS ux_orders_ref;

-- ## replace an existing index
DROP INDEX IF EXISTS ix_orders_status;
CREATE INDEX ix_orders_status ON orders (status ASC, id ASC);

-- ## add foreign key with actions
-- review: sqlite cannot ALTER TABLE ADD FOREIGN KEY (fk_orders_id) — include in CREATE TABLE or recreate orders

-- ## drop foreign key
-- review: SQLite cannot DROP a foreign key (fk_orders_customer) in place — recreate orders to remove it

-- ## add trigger
CREATE TRIGGER trg_orders_before_insert BEFORE INSERT ON orders
FOR EACH ROW
BEGIN SELECT 1; END;

-- ## drop trigger
DROP TRIGGER IF EXISTS trg_orders_audit;

-- ## create table with key, foreign key, index and trigger
CREATE TABLE IF NOT EXISTS shipments (
  id integer NOT NULL,
  order_id integer,
  PRIMARY KEY (id),
  CONSTRAINT fk_shipments_id FOREIGN KEY (order_id) REFERENCES orders (id)
);
CREATE INDEX ix_shipments_id ON shipments (id ASC);
CREATE TRIGGER trg_shipments_before_insert BEFORE INSERT ON shipments
FOR EACH ROW
BEGIN SELECT 1; END;

-- ## drop table
DROP TABLE IF EXISTS orders;
