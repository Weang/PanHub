-- 历史预定失败记录统一改为「暂未找到资源」：不再提示失败，由调度器按周期（24h）自动重试
UPDATE reservation SET status = 'no_resource', last_error = NULL WHERE status = 'failed';
