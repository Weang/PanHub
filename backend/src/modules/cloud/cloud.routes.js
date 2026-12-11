import { Router } from 'express';
import { listAccounts, syncQuarkAccount, browseDir, ensureDirPath, testCookie } from './cloud.service.js';
import { ok } from '../../utils/respond.js';
import { Errors } from '../../utils/errors.js';

const router = Router();

router.get('/accounts', (req, res) => {
  ok(res, listAccounts());
});

/** 校验并同步夸克账号（Cookie 来自系统设置，或在 body 里传 cookie 临时测试并保存） */
router.post('/accounts/sync', async (req, res) => {
  const cookie = req.body?.cookie ? String(req.body.cookie) : undefined;
  const result = await syncQuarkAccount({ cookie });
  ok(res, result);
});

router.post('/accounts/test', async (req, res) => {
  ok(res, await testCookie(req.body?.cookie));
});

/** 目录浏览（只返回目录，便于选择转存/整理目标） */
router.get('/browse', async (req, res) => {
  ok(
    res,
    await browseDir({
      pdirFid: req.query.pdirFid ? String(req.query.pdirFid) : '0',
      page: req.query.page,
      pageSize: req.query.pageSize,
    }),
  );
});

/** 按路径创建目录（已存在则复用） */
router.post('/mkdir', async (req, res) => {
  const raw = req.body?.path;
  if (!raw || typeof raw !== 'string') throw Errors.validation('请提供目录路径，如 /PanHub/剧集');
  const segments = raw.split('/').filter(Boolean);
  ok(res, await ensureDirPath(segments));
});

export default router;
