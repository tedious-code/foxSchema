-- ## add column
ALTER TABLE app.orders ADD nickname VARCHAR(255);

-- ## add column with default, NOT NULL and UNIQUE
ALTER TABLE app.orders ADD qty integer DEFAULT 0 NOT NULL UNIQUE;

-- ## add auto-increment column
ALTER TABLE app.orders ADD seq bigint GENERATED ALWAYS AS IDENTITY NOT NULL WITH DEFAULT;

-- ## drop column
ALTER TABLE app.orders DROP COLUMN note;

-- ## alter column type, nullability and default
ALTER TABLE app.orders ALTER COLUMN status SET DATA TYPE varchar(80);
ALTER TABLE app.orders ALTER COLUMN status SET NOT NULL;
ALTER TABLE app.orders ALTER COLUMN status SET DEFAULT 'open';

-- ## rename a column added in this session
ALTER TABLE app.orders ADD renamed VARCHAR(255);

-- ## composite primary key, reordered
ALTER TABLE app.orders DROP PRIMARY KEY;
ALTER TABLE app.orders ADD CONSTRAINT orders_pkey PRIMARY KEY (customer_id, id);

-- ## remove primary key
ALTER TABLE app.orders DROP PRIMARY KEY;

-- ## add index
CREATE INDEX ix_new ON app.orders (customer_id DESC, id ASC);

-- ## add unique filtered index
CREATE UNIQUE INDEX ux_new ON app.orders (id ASC);

-- ## drop index and unique constraint
DROP INDEX app.ix_orders_status;
DROP INDEX app.ux_orders_ref;

-- ## replace an existing index
DROP INDEX app.ix_orders_status;
CREATE INDEX ix_orders_status ON app.orders (status ASC, id ASC);

-- ## add foreign key with actions
ALTER TABLE app.orders ADD CONSTRAINT fk_orders_id FOREIGN KEY (customer_id) REFERENCES app.customers (id) ON DELETE CASCADE ON UPDATE SET NULL;

-- ## drop foreign key
BEGIN
  DECLARE CONTINUE HANDLER FOR SQLSTATE '42704' BEGIN END;
  EXECUTE IMMEDIATE 'ALTER TABLE app.orders DROP FOREIGN KEY fk_orders_customer';
END;

-- ## add trigger
CREATE TRIGGER trg_orders_before_insert BEFORE INSERT ON app.orders
FOR EACH ROW
BEGIN SELECT 1; END;

-- ## drop trigger
DROP TRIGGER app.trg_orders_audit;

-- ## create table with key, foreign key, index and trigger
-- review: DB2 has no CREATE TABLE IF NOT EXISTS — fails if shipments already exists
CREATE TABLE app.shipments (
  id integer NOT NULL,
  order_id integer,
  PRIMARY KEY (id)
);
CREATE INDEX ix_shipments_id ON app.shipments (id ASC);
ALTER TABLE app.shipments ADD CONSTRAINT fk_shipments_id FOREIGN KEY (order_id) REFERENCES app.orders (id);
CREATE TRIGGER trg_shipments_before_insert BEFORE INSERT ON app.shipments
FOR EACH ROW
BEGIN SELECT 1; END;

-- ## drop table
BEGIN
  DECLARE CONTINUE HANDLER FOR SQLSTATE '42704' BEGIN END;
  EXECUTE IMMEDIATE 'DROP TABLE app.orders';
END
