-- Fox demo sample data: demo_b (the older schema)
-- MariaDB 10.3 or newer (it uses a sequence). Import into an EMPTY database, whatever its name:
-- nothing here names one. Based on docker/init/mariadb/01_seed.sql.

SET NAMES utf8mb4;

CREATE SEQUENCE order_seq START WITH 1 INCREMENT BY 1;

CREATE TABLE customers (
    id    INT AUTO_INCREMENT PRIMARY KEY,
    name  VARCHAR(100) NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE
);

CREATE TABLE products (
    id    INT AUTO_INCREMENT PRIMARY KEY,
    name  VARCHAR(200) NOT NULL,
    price INT NOT NULL,
    stock INT NOT NULL DEFAULT 0
);

CREATE TABLE orders (
    id          BIGINT NOT NULL DEFAULT NEXTVAL(order_seq) PRIMARY KEY,
    customer_id INT NOT NULL,
    total       DECIMAL(12,2) NOT NULL,
    status      VARCHAR(20) NOT NULL DEFAULT 'pending',
    created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE order_items (
    id         INT AUTO_INCREMENT PRIMARY KEY,
    order_id   BIGINT NOT NULL,
    product_id INT NOT NULL,
    qty        INT NOT NULL DEFAULT 0,
    unit_price DECIMAL(10,2)          
);

CREATE TABLE legacy_audit_log (
    id         INT AUTO_INCREMENT PRIMARY KEY,
    action     VARCHAR(50),
    table_name VARCHAR(100),
    logged_at  DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Rows, before the triggers that would change them

INSERT INTO customers (id, name, email)
WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 180)
SELECT i, IF(MOD(i, 45) = 0, 'Name to confirm', CONCAT(ELT(1 + MOD(i, 20), 'Ava','Liam','Mia','Noah','Zoe','Ethan','Ivy','Lucas','Nora','Owen','Ruby','Felix','Hana','Omar','Priya','Diego','Linh','Sofia','Kofi','Elena'), ' ', ELT(1 + MOD(i * 7, 17), 'Nguyen','Smith','Garcia','Kim','Patel','Brown','Silva','Khan','Rossi','Tran','Lopez','Wright','Sato','Meyer','Cohen','Adams','Novak'))), CONCAT('customer', i, '@example.com')
FROM n;

INSERT INTO products (id, name, price, stock)
WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 48)
SELECT i, CONCAT(ELT(1 + MOD(i - 1, 12), 'Trail Backpack','Steel Bottle','Desk Lamp','Wool Blanket','Chef Knife','Yoga Mat','Travel Mug','Notebook Set','Rain Jacket','Camp Stove','Cast Iron Pan','Headphones'), ' ', ELT(1 + FLOOR((i - 1) / 12), 'Classic', 'Plus', 'Pro', 'Mini', 'Max')), FLOOR(9.95 + MOD(i * 37, 140)), MOD(i * 13, 90)
FROM n;

INSERT INTO orders (id, customer_id, total, status, created_at)
WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 600)
SELECT 1000 + i, 1 + MOD(i * 17, 180), 20 + MOD(i * 29, 300),
       ELT(1 + MOD(i, 3), 'delivered', 'shipped', 'pending'), '2026-02-01' + INTERVAL i * 5 HOUR
FROM n;

INSERT INTO order_items (order_id, product_id, qty, unit_price)
SELECT o.id, p.id, 1 + MOD(o.id, 3), p.price FROM orders o JOIN products p ON p.id = 1 + MOD(o.id * 11, 48);

INSERT INTO legacy_audit_log (action, table_name, logged_at) VALUES
  ('import', 'customers', '2026-01-15 09:00:00'), ('import', 'products', '2026-01-15 09:05:00'), ('cleanup', 'orders', '2026-03-02 22:30:00');

SELECT SETVAL(order_seq, 1600);

CREATE INDEX idx_orders_customer ON orders(customer_id);
CREATE INDEX idx_b_orders_created ON orders(created_at);

CREATE VIEW v_order_summary AS
SELECT o.id, o.total, o.status, o.created_at, oi.qty, oi.unit_price
FROM   orders o JOIN order_items oi ON oi.order_id = o.id;

CREATE VIEW v_active_products AS
SELECT id, name, price
FROM   products
WHERE  stock > 0;

DELIMITER $$

CREATE FUNCTION fn_get_discount(p_price DECIMAL(10,2), p_qty INT)
RETURNS DECIMAL(10,2) DETERMINISTIC
BEGIN
  IF p_qty >= 20 THEN RETURN p_price * 0.15;
  ELSEIF p_qty >= 10 THEN RETURN p_price * 0.08;
  ELSE RETURN 0;
  END IF;
END$$

CREATE TRIGGER trg_item_price_check
BEFORE INSERT ON order_items
FOR EACH ROW
BEGIN
  IF NEW.qty <= 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invalid qty';
  END IF;
END$$

CREATE TRIGGER trg_b_orders_touch
BEFORE UPDATE ON orders
FOR EACH ROW
BEGIN
  SET NEW.status = NEW.status;
END$$

DELIMITER ;
