import { Router } from 'express';
import { getSettingsPublic, updateSettings } from './settings.service.js';
import { ok } from '../../utils/respond.js';

const router = Router();

router.get('/', (req, res) => {
  ok(res, getSettingsPublic());
});

router.put('/', (req, res) => {
  ok(res, updateSettings(req.body || {}));
});

router.post('/', (req, res) => {
  ok(res, updateSettings(req.body || {}));
});

export default router;
