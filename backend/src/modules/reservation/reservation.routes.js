import { Router } from 'express';
import { ok } from '../../utils/respond.js';
import * as service from './reservation.service.js';

const router = Router();

router.get('/', (req, res) => {
  ok(res, { items: service.listReservations() });
});

router.post('/', (req, res) => {
  ok(res, service.createReservation(req.body || {}));
});

router.delete('/:id', (req, res) => {
  ok(res, service.cancelReservation(req.params.id));
});

export default router;
