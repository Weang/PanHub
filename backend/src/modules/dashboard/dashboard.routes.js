import { Router } from 'express';
import { getDashboard } from './dashboard.service.js';

const router = Router();

router.get('/', (req, res) => {
  res.json({ ok: true, data: getDashboard() });
});

export default router;
