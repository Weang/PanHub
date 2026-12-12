import { Router } from 'express';
import * as service from './media.service.js';

const router = Router();

router.get('/', (req, res) => {
  res.json({ ok: true, data: service.listMedia(req.query || {}) });
});

router.get('/years', (req, res) => {
  res.json({ ok: true, data: service.listYears(req.query.type) });
});

router.get('/:id', (req, res) => {
  res.json({ ok: true, data: service.getMediaDetail(req.params.id) });
});

router.get('/:id/episodes', async (req, res, next) => {
  try {
    res.json({ ok: true, data: await service.getEpisodes(req.params.id, req.query.season ?? null) });
  } catch (error) {
    next(error);
  }
});

router.get('/:id/seasons', (req, res) => {
  const detail = service.getMediaDetail(req.params.id);
  res.json({ ok: true, data: { seasons: detail.seasons } });
});

export default router;
