-- ## add column
ALTER TABLE orders ADD nickname nvarchar(255);

-- ## add column with default, NOT NULL and UNIQUE
ALTER TABLE orders ADD qty integer DEFAULT 0 NOT NULL UNIQUE;

-- ## add auto-increment column
ALTER TABLE orders ADD seq bigint IDENTITY(1,1) NOT NULL;

-- ## drop column
ALTER TABLE orders DROP COLUMN note;

-- ## alter column type, nullability and default
DECLARE @df_nkl49s sysname, @dd_nkl49s nvarchar(max); SELECT @df_nkl49s = dc.name, @dd_nkl49s = dc.definition FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID('orders') AND c.name = 'status'; IF @df_nkl49s IS NOT NULL EXEC('ALTER TABLE orders DROP CONSTRAINT [' + @df_nkl49s + ']'); ALTER TABLE orders ALTER COLUMN status varchar(80) NOT NULL; IF @df_nkl49s IS NOT NULL EXEC('ALTER TABLE orders ADD CONSTRAINT [' + @df_nkl49s + '] DEFAULT ' + @dd_nkl49s + ' FOR status');
DECLARE @df_1krxhfb sysname; SELECT @df_1krxhfb = dc.name FROM sys.default_constraints dc JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id WHERE dc.parent_object_id = OBJECT_ID('orders') AND c.name = 'status'; IF @df_1krxhfb IS NOT NULL EXEC('ALTER TABLE orders DROP CONSTRAINT [' + @df_1krxhfb + ']'); ALTER TABLE orders ADD DEFAULT 'open' FOR status;

-- ## rename a column added in this session
ALTER TABLE orders ADD renamed nvarchar(255);

-- ## composite primary key, reordered
ALTER TABLE orders DROP CONSTRAINT orders_pkey;
ALTER TABLE orders ADD CONSTRAINT orders_pkey PRIMARY KEY (customer_id, id);

-- ## remove primary key
ALTER TABLE orders DROP CONSTRAINT orders_pkey;

-- ## add index
CREATE INDEX ix_new ON orders (customer_id DESC, id ASC);

-- ## add unique filtered index
CREATE UNIQUE INDEX ux_new ON orders (id ASC) WHERE id > 0;

-- ## drop index and unique constraint
DROP INDEX ix_orders_status ON orders;
ALTER TABLE orders DROP CONSTRAINT ux_orders_ref;

-- ## replace an existing index
DROP INDEX ix_orders_status ON orders;
CREATE INDEX ix_orders_status ON orders (status ASC, id ASC);

-- ## add foreign key with actions
ALTER TABLE orders ADD CONSTRAINT fk_orders_id FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE ON UPDATE SET NULL;

-- ## drop foreign key
ALTER TABLE orders DROP CONSTRAINT fk_orders_customer;

-- ## add trigger
CREATE TRIGGER trg_orders_after_insert ON orders
AFTER INSERT
AS
BEGIN SELECT 1; END;

-- ## drop trigger
DROP TRIGGER IF EXISTS trg_orders_audit;

-- ## create table with key, foreign key, index and trigger
IF OBJECT_ID(N'shipments', N'U') IS NULL
CREATE TABLE shipments (
  id integer NOT NULL,
  order_id integer,
  PRIMARY KEY (id)
);
CREATE INDEX ix_shipments_id ON shipments (id ASC);
ALTER TABLE shipments ADD CONSTRAINT fk_shipments_id FOREIGN KEY (order_id) REFERENCES orders (id);
CREATE TRIGGER trg_shipments_after_insert ON shipments
AFTER INSERT
AS
BEGIN SELECT 1; END;

-- ## drop table
DROP TABLE IF EXISTS orders;
