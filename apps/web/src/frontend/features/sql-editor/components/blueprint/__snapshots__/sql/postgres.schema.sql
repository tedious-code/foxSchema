-- ## add column
ALTER TABLE app.orders ADD COLUMN nickname varchar(255);

-- ## add column with default, NOT NULL and UNIQUE
ALTER TABLE app.orders ADD COLUMN qty integer DEFAULT 0 NOT NULL UNIQUE;

-- ## add auto-increment column
ALTER TABLE app.orders ADD COLUMN seq bigint GENERATED ALWAYS AS IDENTITY NOT NULL;

-- ## drop column
ALTER TABLE app.orders DROP COLUMN note;

-- ## alter column type, nullability and default
ALTER TABLE app.orders ALTER COLUMN status DROP DEFAULT;
ALTER TABLE app.orders ALTER COLUMN status TYPE varchar(80) USING status::varchar(80);
ALTER TABLE app.orders ALTER COLUMN status SET NOT NULL;
ALTER TABLE app.orders ALTER COLUMN status SET DEFAULT 'open';
ALTER TABLE app.orders ALTER COLUMN status SET DEFAULT 'open';

-- ## rename a column added in this session
ALTER TABLE app.orders ADD COLUMN renamed varchar(255);

-- ## composite primary key, reordered
ALTER TABLE app.orders DROP CONSTRAINT orders_pkey;
ALTER TABLE app.orders ADD CONSTRAINT orders_pkey PRIMARY KEY (customer_id, id);

-- ## remove primary key
ALTER TABLE app.orders DROP CONSTRAINT orders_pkey;

-- ## add index
CREATE INDEX ix_new ON app.orders (customer_id DESC, id ASC);

-- ## add unique filtered index
CREATE UNIQUE INDEX ux_new ON app.orders (id ASC) WHERE id > 0;

-- ## drop index and unique constraint
DROP INDEX IF EXISTS app.ix_orders_status;
DROP INDEX IF EXISTS app.ux_orders_ref;

-- ## replace an existing index
DROP INDEX IF EXISTS app.ix_orders_status;
CREATE INDEX ix_orders_status ON app.orders (status ASC, id ASC);

-- ## add foreign key with actions
ALTER TABLE app.orders ADD CONSTRAINT fk_orders_id FOREIGN KEY (customer_id) REFERENCES app.customers (id) ON DELETE CASCADE ON UPDATE SET NULL;

-- ## drop foreign key
ALTER TABLE app.orders DROP CONSTRAINT IF EXISTS fk_orders_customer;

-- ## add trigger
CREATE TRIGGER trg_orders_before_insert
BEFORE INSERT ON app.orders
FOR EACH ROW
EXECUTE FUNCTION BEGIN SELECT 1; END;

-- ## drop trigger
DROP TRIGGER IF EXISTS trg_orders_audit ON app.orders;

-- ## create table with key, foreign key, index and trigger
CREATE TABLE IF NOT EXISTS app.shipments (
  id integer NOT NULL,
  order_id integer,
  PRIMARY KEY (id)
);
CREATE INDEX ix_shipments_id ON app.shipments (id ASC);
ALTER TABLE app.shipments ADD CONSTRAINT fk_shipments_id FOREIGN KEY (order_id) REFERENCES app.orders (id);
CREATE TRIGGER trg_shipments_before_insert
BEFORE INSERT ON app.shipments
FOR EACH ROW
EXECUTE FUNCTION BEGIN SELECT 1; END;

-- ## drop table
DROP TABLE IF EXISTS app.orders;
