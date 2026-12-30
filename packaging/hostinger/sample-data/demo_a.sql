-- Fox demo sample data: demo_a (the newer schema)
-- MariaDB 10.3 or newer (it uses a sequence). Import into an EMPTY database, whatever its name:
-- nothing here names one. Based on docker/init/mariadb/01_seed.sql.

SET NAMES utf8mb4;

CREATE SEQUENCE order_seq START WITH 1000 INCREMENT BY 1;

CREATE TABLE categories (
    id        INT AUTO_INCREMENT PRIMARY KEY,
    name      VARCHAR(100) NOT NULL,
    slug      VARCHAR(100) NOT NULL UNIQUE,
    parent_id INT
);

CREATE TABLE customers (
    id         INT AUTO_INCREMENT PRIMARY KEY,
    name       VARCHAR(150) NOT NULL,
    email      VARCHAR(255) NOT NULL UNIQUE,
    phone      VARCHAR(20),
    tier       VARCHAR(10) NOT NULL DEFAULT 'standard',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE products (
    id          INT AUTO_INCREMENT PRIMARY KEY,
    name        VARCHAR(200) NOT NULL,
    sku         VARCHAR(50)  NOT NULL UNIQUE,
    price       DECIMAL(10,2) NOT NULL,
    stock       INT NOT NULL DEFAULT 0,
    category_id INT,
    active      TINYINT(1) NOT NULL DEFAULT 1,
    created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_product_category FOREIGN KEY (category_id) REFERENCES categories(id)
);

CREATE TABLE orders (
    id          BIGINT NOT NULL DEFAULT NEXTVAL(order_seq) PRIMARY KEY,
    customer_id INT NOT NULL,
    total       DECIMAL(12,2) NOT NULL,
    status      VARCHAR(20) NOT NULL DEFAULT 'pending',
    notes       TEXT,
    created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_order_customer FOREIGN KEY (customer_id) REFERENCES customers(id)
);

CREATE TABLE order_items (
    id          INT AUTO_INCREMENT PRIMARY KEY,
    order_id    BIGINT NOT NULL,
    product_id  INT NOT NULL,
    qty         INT NOT NULL DEFAULT 1,
    unit_price  DECIMAL(10,2) NOT NULL,
    CONSTRAINT fk_item_order   FOREIGN KEY (order_id)   REFERENCES orders(id),
    CONSTRAINT fk_item_product FOREIGN KEY (product_id) REFERENCES products(id)
);

CREATE TABLE coupons (
    id           INT AUTO_INCREMENT PRIMARY KEY,
    code         VARCHAR(30) NOT NULL UNIQUE,
    discount_pct DECIMAL(5,2) NOT NULL DEFAULT 0,
    valid_until  DATE
);

CREATE TABLE order_coupons (
    order_id   BIGINT NOT NULL,
    coupon_id  INT NOT NULL,
    applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (order_id, coupon_id),
    CONSTRAINT fk_oc_order  FOREIGN KEY (order_id)  REFERENCES orders(id),
    CONSTRAINT fk_oc_coupon FOREIGN KEY (coupon_id) REFERENCES coupons(id)
);

-- Rows, before the triggers that would change them

INSERT INTO categories (id, name, slug, parent_id) VALUES
  (1, 'Outdoor', 'outdoor', NULL), (2, 'Home', 'home', NULL), (3, 'Travel', 'travel', 1),
  (4, 'Kitchen', 'kitchen', 2), (5, 'Office', 'office', 2), (6, 'Fitness', 'fitness', 1);

INSERT INTO customers (id, name, email, phone, tier, created_at)
WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 200)
SELECT i, CONCAT(ELT(1 + MOD(i, 20), 'Ava','Liam','Mia','Noah','Zoe','Ethan','Ivy','Lucas','Nora','Owen','Ruby','Felix','Hana','Omar','Priya','Diego','Linh','Sofia','Kofi','Elena'), ' ', ELT(1 + MOD(i * 7, 17), 'Nguyen','Smith','Garcia','Kim','Patel','Brown','Silva','Khan','Rossi','Tran','Lopez','Wright','Sato','Meyer','Cohen','Adams','Novak')), CONCAT('customer', i, '@example.com'), CONCAT('555-01', LPAD(MOD(i, 100), 2, '0')),
       CASE WHEN MOD(i, 20) = 0 THEN 'vip' WHEN MOD(i, 6) = 0 THEN 'gold' ELSE 'standard' END,
       '2026-01-01' + INTERVAL i DAY
FROM n;

INSERT INTO products (id, name, sku, price, stock, category_id, active, created_at)
WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 60)
SELECT i, CONCAT(ELT(1 + MOD(i - 1, 12), 'Trail Backpack','Steel Bottle','Desk Lamp','Wool Blanket','Chef Knife','Yoga Mat','Travel Mug','Notebook Set','Rain Jacket','Camp Stove','Cast Iron Pan','Headphones'), ' ', ELT(1 + FLOOR((i - 1) / 12), 'Classic', 'Plus', 'Pro', 'Mini', 'Max')), CONCAT('SKU-', LPAD(i, 4, '0')), 9.95 + MOD(i * 37, 140), MOD(i * 13, 90),
       1 + MOD(i, 6), IF(MOD(i, 15) = 0, 0, 1), '2026-01-01' + INTERVAL i DAY
FROM n;

INSERT INTO orders (id, customer_id, total, status, notes, created_at)
WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 900)
SELECT 1000 + i, 1 + MOD(i * 17, 200), 0,
       ELT(1 + MOD(i, 5), 'delivered', 'delivered', 'shipped', 'confirmed', 'pending'),
       IF(MOD(i, 25) = 0, 'Leave at the front desk', NULL), '2026-02-01' + INTERVAL i * 5 HOUR
FROM n;

INSERT INTO order_items (order_id, product_id, qty, unit_price)
WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 900)
SELECT 1000 + n.i, p.id, 1 + MOD(n.i + k.i, 4), p.price
FROM n
JOIN (SELECT 0 AS i UNION ALL SELECT 1 UNION ALL SELECT 2) k ON k.i <= MOD(n.i, 3)
JOIN products p ON p.id = 1 + MOD(n.i * 11 + k.i * 7, 60);

UPDATE orders o
SET total = (SELECT SUM(qty * unit_price) FROM order_items WHERE order_id = o.id);

INSERT INTO coupons (id, code, discount_pct, valid_until) VALUES
  (1, 'WELCOME10', 10, '2027-12-31'), (2, 'SPRING15', 15, '2027-05-31'), (3, 'VIP20', 20, NULL);

INSERT INTO order_coupons (order_id, coupon_id, applied_at)
SELECT id, 1 + MOD(id, 3), created_at FROM orders WHERE MOD(id, 12) = 0;

SELECT SETVAL(order_seq, 1900);

CREATE INDEX idx_products_category ON products(category_id);
CREATE INDEX idx_products_sku      ON products(sku);
CREATE INDEX idx_orders_customer   ON orders(customer_id);
CREATE INDEX idx_orders_status     ON orders(status);
CREATE INDEX idx_items_order       ON order_items(order_id);

CREATE VIEW v_customer_orders AS
SELECT c.id AS customer_id, c.name, c.email, c.tier,
       COUNT(o.id)              AS order_count,
       COALESCE(SUM(o.total),0) AS total_spent
FROM   customers c
LEFT JOIN orders o ON o.customer_id = c.id
GROUP BY c.id, c.name, c.email, c.tier;

CREATE VIEW v_low_stock AS
SELECT id, name, sku, stock, category_id
FROM   products
WHERE  stock < 10 AND active = 1;

CREATE VIEW v_active_products AS
SELECT id, name, price, sku
FROM   products
WHERE  stock > 0 AND active = 1;

DELIMITER $$

CREATE FUNCTION fn_get_discount(p_price DECIMAL(10,2), p_qty INT)
RETURNS DECIMAL(10,2) DETERMINISTIC
BEGIN
  IF p_qty >= 10 THEN RETURN p_price * 0.10;
  ELSEIF p_qty >= 5 THEN RETURN p_price * 0.05;
  ELSE RETURN 0;
  END IF;
END$$

CREATE FUNCTION fn_order_total(p_order_id BIGINT)
RETURNS DECIMAL(12,2) READS SQL DATA
BEGIN
  DECLARE v_total DECIMAL(12,2);
  SELECT SUM(qty * unit_price) INTO v_total
  FROM   order_items WHERE order_id = p_order_id;
  RETURN COALESCE(v_total, 0);
END$$

CREATE PROCEDURE sp_confirm_order(IN p_order_id BIGINT)
BEGIN
  UPDATE orders SET status = 'confirmed' WHERE id = p_order_id;
END$$

CREATE PROCEDURE sp_restock_product(IN p_product_id INT, IN p_qty INT)
BEGIN
  UPDATE products SET stock = stock + p_qty WHERE id = p_product_id;
END$$

CREATE TRIGGER trg_decrement_stock
AFTER INSERT ON order_items
FOR EACH ROW
BEGIN
  UPDATE products SET stock = stock - NEW.qty WHERE id = NEW.product_id;
END$$

CREATE TRIGGER trg_validate_qty
BEFORE INSERT ON order_items
FOR EACH ROW
BEGIN
  IF NEW.qty <= 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'qty must be positive';
  END IF;
END$$

CREATE FUNCTION fn_tier_priority(p_tier VARCHAR(10))
RETURNS INT DETERMINISTIC
BEGIN
  RETURN IF(p_tier IN ('gold', 'vip'), 1, 0);
END$$

CREATE TRIGGER trg_customer_tier
BEFORE INSERT ON customers
FOR EACH ROW
BEGIN
  IF fn_tier_priority(NEW.tier) = 0 THEN SET NEW.tier = 'standard'; END IF;
END$$

CREATE TRIGGER trg_item_price_check
BEFORE INSERT ON order_items
FOR EACH ROW
BEGIN
  IF NEW.qty <= 0 OR NEW.unit_price < 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invalid order item';
  END IF;
END$$

DELIMITER ;
