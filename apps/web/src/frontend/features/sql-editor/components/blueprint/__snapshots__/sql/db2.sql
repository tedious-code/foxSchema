-- ## add column
ALTER TABLE orders ADD nickname VARCHAR(255);

-- ## add column with default, NOT NULL and UNIQUE
ALTER TABLE orders ADD qty integer DEFAULT 0 NOT NULL UNIQUE;

-- ## add auto-increment column
ALTER TABLE orders ADD seq bigint GENERATED ALWAYS AS IDENTITY NOT NULL WITH DEFAULT;

-- ## drop column
ALTER TABLE orders DROP COLUMN note;

-- ## alter column type, nullability and default
ALTER TABLE orders ALTER COLUMN status SET DATA TYPE varchar(80);
ALTER TABLE orders ALTER COLUMN status SET NOT NULL;
ALTER TABLE orders ALTER COLUMN status SET DEFAULT 'open';

-- ## rename a column added in this session
ALTER TABLE orders ADD renamed VARCHAR(255);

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
DROP INDEX ix_orders_status;
DROP INDEX ux_orders_ref;

-- ## replace an existing index
DROP INDEX ix_orders_status;
CREATE INDEX ix_orders_status ON orders (status ASC, id ASC);

-- ## add foreign key with actions
ALTER TABLE orders ADD CONSTRAINT fk_orders_id FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE ON UPDATE SET NULL;

-- ## drop foreign key
BEGIN
  DECLARE CONTINUE HANDLER FOR SQLSTATE '42704' BEGIN END;
  EXECUTE IMMEDIATE 'ALTER TABLE orders DROP FOREIGN KEY fk_orders_customer';
END;

-- ## add trigger
CREATE TRIGGER trg_orders_before_insert BEFORE INSERT ON orders
FOR EACH ROW
BEGIN SELECT 1; END;

-- ## drop trigger
DROP TRIGGER trg_orders_audit;

-- ## create table with key, foreign key, index and trigger
-- review: DB2 has no CREATE TABLE IF NOT EXISTS — fails if shipments already exists
CREATE TABLE shipments (
  id integer NOT NULL,
  order_id integer,
  PRIMARY KEY (id)
);
CREATE INDEX ix_shipments_id ON shipments (id ASC);
ALTER TABLE shipments ADD CONSTRAINT fk_shipments_id FOREIGN KEY (order_id) REFERENCES orders (id);
CREATE TRIGGER trg_shipments_before_insert BEFORE INSERT ON shipments
FOR EACH ROW
BEGIN SELECT 1; END;

-- ## drop table
BEGIN
  DECLARE CONTINUE HANDLER FOR SQLSTATE '42704' BEGIN END;
  EXECUTE IMMEDIATE 'DROP TABLE orders';
END
