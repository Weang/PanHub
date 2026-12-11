-- 数据修正：每个网盘把最早创建的账号标为默认
-- 010 只加了 is_default 列，存量账号默认值都是 0，界面上不会显示「默认」。

UPDATE cloud_account
SET is_default = 1
WHERE id IN (
  SELECT MIN(id) FROM cloud_account GROUP BY provider
);
