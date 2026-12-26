-- ## add column
ALTER TABLE orders ADD nickname VARCHAR2(1000);

-- ## add column with default, NOT NULL and UNIQUE
ALTER TABLE orders ADD qty integer DEFAULT 0 NOT NULL UNIQUE;

-- ## add auto-increment column
ALTER TABLE orders ADD seq bigint GENERATED ALWAYS AS IDENTITY NOT NULL;

-- ## drop column
ALTER TABLE orders DROP COLUMN note;

-- ## alter column type, nullability and default
ALTER TABLE orders MODIFY status varchar(80) NOT NULL;
ALTER TABLE orders MODIFY (status DEFAULT 'open');

-- ## rename a column added in this session
ALTER TABLE orders ADD renamed VARCHAR2(1000);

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
BEGIN
  EXECUTE IMMEDIATE 'DROP INDEX ix_orders_status';
EXCEPTION
  WHEN OTHERS THEN IF SQLCODE != -1418 THEN RAISE; END IF;
END;
BEGIN
  EXECUTE IMMEDIATE 'DROP INDEX ux_orders_ref';
EXCEPTION
  WHEN OTHERS THEN IF SQLCODE != -1418 THEN RAISE; END IF;
END;

-- ## replace an existing index
BEGIN
  EXECUTE IMMEDIATE 'DROP INDEX ix_orders_status';
EXCEPTION
  WHEN OTHERS THEN IF SQLCODE != -1418 THEN RAISE; END IF;
END;
CREATE INDEX ix_orders_status ON orders (status ASC, id ASC);

-- ## add foreign key with actions
ALTER TABLE orders ADD CONSTRAINT fk_orders_id FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE ON UPDATE SET NULL;

-- ## drop foreign key
ALTER TABLE orders DROP CONSTRAINT fk_orders_customer;

-- ## add trigger
CREATE OR REPLACE TRIGGER trg_orders_before_insert
BEFORE INSERT ON orders
FOR EACH ROW
BEGIN SELECT 1; END;

-- ## drop trigger
BEGIN
  EXECUTE IMMEDIATE 'DROP TRIGGER trg_orders_audit';
EXCEPTION
  WHEN OTHERS THEN IF SQLCODE != -4080 THEN RAISE; END IF;
END;

-- ## create table with key, foreign key, index and trigger
CREATE TABLE IF NOT EXISTS shipments (
  id integer NOT NULL,
  order_id integer,
  PRIMARY KEY (id)
);
CREATE INDEX ix_shipments_id ON shipments (id ASC);
ALTER TABLE shipments ADD CONSTRAINT fk_shipments_id FOREIGN KEY (order_id) REFERENCES orders (id);
CREATE OR REPLACE TRIGGER trg_shipments_before_insert
BEFORE INSERT ON shipments
FOR EACH ROW
BEGIN SELECT 1; END;

-- ## drop table
BEGIN
  EXECUTE IMMEDIATE 'DROP TABLE orders CASCADE CONSTRAINTS';
EXCEPTION
  WHEN OTHERS THEN IF SQLCODE != -942 THEN RAISE; END IF;
END;
