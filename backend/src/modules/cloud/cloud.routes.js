import { Router } from 'express';
import {
  browseDir,
  browseProviderDir,
  createCloudAccount,
  deleteCloudAccount,
  ensureDirPath,
  listAccounts,
  listProviderTypes,
  refreshCloudAccount,
  setDefaultCloudAccount,
  syncProviderAccount,
  syncQuarkAccount,
  testCookie,
  testProviderCredential,
  updateCloudAccount,
} from './cloud.service.js';
import { getCloudProviderMeta } from '../../adapters/cloud/index.js';
import { ok } from '../../utils/respond.js';
import { Errors } from '../../utils/errors.js';

const router = Router();

router.get('/accounts', (req, res) => {
  ok(res, listAccounts());
});

/** 新增账号：引导式流程（先选网盘类型，再填凭据与转存路径） */
router.post('/accounts', async (req, res) => {
  ok(res, await createCloudAccount(req.body || {}));
});

router.put('/accounts/:id', (req, res) => {
  ok(res, updateCloudAccount(req.params.id, req.body || {}));
});

router.delete('/accounts/:id', (req, res) => {
  ok(res, deleteCloudAccount(req.params.id));
});

router.post('/accounts/:id/default', (req, res) => {
  ok(res, setDefaultCloudAccount(req.params.id));
});

router.post('/accounts/:id/refresh', async (req, res) => {
  ok(res, await refreshCloudAccount(req.params.id));
});

/** 网盘类型清单：前端据此渲染凭据表单与禁用态 */
router.get('/providers', (req, res) => {
  ok(res, listProviderTypes());
});

/** 校验并同步账号（provider 省略时按夸克处理，兼容旧前端） */
router.post('/accounts/sync', async (req, res) => {
  const provider = req.body?.provider ? String(req.body.provider) : 'quark';
  const credential = req.body?.credential ? String(req.body.credential) : undefined;
  if (provider === 'quark') {
    const cookie = req.body?.cookie ? String(req.body.cookie) : credential;
    ok(res, await syncQuarkAccount({ cookie }));
    return;
  }
  ok(res, await syncProviderAccount({ provider, credential }));
});

router.post('/accounts/test', async (req, res) => {
  const provider = req.body?.provider ? String(req.body.provider) : 'quark';
  const credential = req.body?.credential ? String(req.body.credential) : req.body?.cookie;
  if (provider === 'quark') {
    ok(res, await testCookie(credential));
    return;
  }
  ok(res, await testProviderCredential({ provider, credential }));
});

/** 目录浏览（只返回目录，便于选择转存/整理目标） */
router.get('/browse', async (req, res) => {
  const provider = req.query.provider ? String(req.query.provider) : 'quark';
  const params = {
    provider,
    pdirFid: req.query.pdirFid ? String(req.query.pdirFid) : '0',
    page: req.query.page,
    pageSize: req.query.pageSize,
  };
  ok(res, provider === 'quark' && !req.query.provider ? await browseDir(params) : await browseProviderDir(params));
});

/** 按路径创建目录（已存在则复用）；仅夸克实现了 mkdir */
router.post('/mkdir', async (req, res) => {
  const provider = req.body?.provider ? String(req.body.provider) : 'quark';
  if (provider !== 'quark') {
    const label = getCloudProviderMeta(provider)?.label || provider;
    throw Errors.unsupported(`${label} 暂不支持创建目录：接口尚未接入`);
  }
  const raw = req.body?.path;
  if (!raw || typeof raw !== 'string') throw Errors.validation('请提供目录路径，如 /PanHub/剧集');
  const segments = raw.split('/').filter(Boolean);
  ok(res, await ensureDirPath(segments));
});

export default router;
