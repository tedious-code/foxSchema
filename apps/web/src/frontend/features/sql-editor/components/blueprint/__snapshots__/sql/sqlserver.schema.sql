-- ## add column
ALTER TABLE app.orders ADD nickname nvarchar(255);

-- ## add column with default, NOT NULL and UNIQUE
ALTER TABLE app.orders ADD qty integer DEFAULT 0 NOT NULL UNIQUE;

-- ## add auto-increment column
ALTER TABLE app.orders ADD seq bigint IDENTITY(1,1) NOT NULL;

-- ## drop column
ALTER TABLE app.orders DROP COLUMN note;

-- ## alter column type, nullability and default
DECLARE @df_9lfg6j sysname, @dd_9lfg6j nvarchar(max); SELECT @df_9lfg6j = dc.name, @dd_9lfg6j = dc.definition FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID('app.orders') AND c.name = 'status'; IF @df_9lfg6j IS NOT NULL EXEC('ALTER TABLE app.orders DROP CONSTRAINT [' + @df_9lfg6j + ']'); ALTER TABLE app.orders ALTER COLUMN status varchar(80) NOT NULL; IF @df_9lfg6j IS NOT NULL EXEC('ALTER TABLE app.orders ADD CONSTRAINT [' + @df_9lfg6j + '] DEFAULT ' + @dd_9lfg6j + ' FOR status');
DECLARE @df_mwke9y sysname; SELECT @df_mwke9y = dc.name FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID('app.orders') AND c.name = 'status'; IF @df_mwke9y IS NOT NULL EXEC('ALTER TABLE app.orders DROP CONSTRAINT [' + @df_mwke9y + ']'); ALTER TABLE app.orders ADD DEFAULT 'open' FOR status;

-- ## rename a column added in this session
ALTER TABLE app.orders ADD renamed nvarchar(255);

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
DROP INDEX ix_orders_status ON app.orders;
ALTER TABLE app.orders DROP CONSTRAINT ux_orders_ref;

-- ## replace an existing index
DROP INDEX ix_orders_status ON app.orders;
CREATE INDEX ix_orders_status ON app.orders (status ASC, id ASC);

-- ## add foreign key with actions
ALTER TABLE app.orders ADD CONSTRAINT fk_orders_id FOREIGN KEY (customer_id) REFERENCES app.customers (id) ON DELETE CASCADE ON UPDATE SET NULL;

-- ## drop foreign key
ALTER TABLE app.orders DROP CONSTRAINT fk_orders_customer;

-- ## add trigger
CREATE TRIGGER trg_orders_after_insert ON app.orders
AFTER INSERT
AS
BEGIN SELECT 1; END;

-- ## drop trigger
DROP TRIGGER IF EXISTS app.trg_orders_audit;

-- ## create table with key, foreign key, index and trigger
IF OBJECT_ID(N'app.shipments', N'U') IS NULL
CREATE TABLE app.shipments (
  id integer NOT NULL,
  order_id integer,
  PRIMARY KEY (id)
);
CREATE INDEX ix_shipments_id ON app.shipments (id ASC);
ALTER TABLE app.shipments ADD CONSTRAINT fk_shipments_id FOREIGN KEY (order_id) REFERENCES app.orders (id);
CREATE TRIGGER trg_shipments_after_insert ON app.shipments
AFTER INSERT
AS
BEGIN SELECT 1; END;

-- ## drop table
DROP TABLE IF EXISTS app.orders;
