-- ## add column
ALTER TABLE orders ADD nickname varchar(255);

-- ## add column with default, NOT NULL and UNIQUE
ALTER TABLE orders ADD qty integer DEFAULT 0 NOT NULL UNIQUE;

-- ## add auto-increment column
ALTER TABLE orders ADD seq bigint AUTO_INCREMENT NOT NULL;

-- ## drop column
ALTER TABLE orders DROP note;

-- ## alter column type, nullability and default
ALTER TABLE orders MODIFY COLUMN status varchar(80) NOT NULL DEFAULT 'open';
ALTER TABLE orders ALTER COLUMN status SET DEFAULT 'open';

-- ## rename a column added in this session
ALTER TABLE orders ADD renamed varchar(255);

-- ## composite primary key, reordered
ALTER TABLE orders DROP PRIMARY KEY;
ALTER TABLE orders ADD CONSTRAINT orders_pkey PRIMARY KEY (customer_id, id);

-- ## remove primary key
ALTER TABLE orders DROP PRIMARY KEY;

-- ## add index
CREATE INDEX ix_new ON orders (customer_id DESC, id ASC);

-- ## add unique filtered index
CREATE UNIQUE INDEX ux_new ON orders (id ASC);

-- ## drop index and unique constraint
DROP INDEX ix_orders_status ON orders;
DROP INDEX ux_orders_ref ON orders;

-- ## replace an existing index
DROP INDEX ix_orders_status ON orders;
CREATE INDEX ix_orders_status ON orders (status ASC, id ASC);

-- ## add foreign key with actions
ALTER TABLE orders ADD CONSTRAINT fk_orders_id FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE ON UPDATE SET NULL;

-- ## drop foreign key
ALTER TABLE orders DROP FOREIGN KEY fk_orders_customer;

-- ## add trigger
CREATE TRIGGER trg_orders_before_insert BEFORE INSERT ON orders FOR EACH ROW
BEGIN SELECT 1; END;

-- ## drop trigger
DROP TRIGGER IF EXISTS trg_orders_audit;

-- ## create table with key, foreign key, index and trigger
CREATE TABLE IF NOT EXISTS shipments (
  id integer NOT NULL,
  order_id integer,
  PRIMARY KEY (id)
);
CREATE INDEX ix_shipments_id ON shipments (id ASC);
ALTER TABLE shipments ADD CONSTRAINT fk_shipments_id FOREIGN KEY (order_id) REFERENCES orders (id);
CREATE TRIGGER trg_shipments_before_insert BEFORE INSERT ON shipments FOR EACH ROW
BEGIN SELECT 1; END;

-- ## drop table
DROP TABLE IF EXISTS orders;
