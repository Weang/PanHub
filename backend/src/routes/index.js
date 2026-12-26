import { Router } from 'express';
import libraryRoutes from '../modules/library/library.routes.js';
import mediaRoutes from '../modules/media/media.routes.js';
import dashboardRoutes from '../modules/dashboard/dashboard.routes.js';
import taskRoutes from '../modules/task/task.routes.js';
import settingsRoutes from '../modules/settings/settings.routes.js';
import systemRoutes from '../modules/system/system.routes.js';
import imagesRoutes from '../modules/images/images.routes.js';
import eventsRoutes from '../modules/task/events.routes.js';
import metadataRoutes from '../modules/metadata/metadata.routes.js';
import missingRoutes from '../modules/missing/missing.routes.js';
import resourceRoutes from '../modules/resource/resource.routes.js';
import cloudRoutes from '../modules/cloud/cloud.routes.js';
import transferRoutes from '../modules/transfer/transfer.routes.js';
import followRoutes from '../modules/follow/follow.routes.js';
import movieCollectionRoutes from '../modules/collection/collection.routes.js';
import ingestRoutes from '../modules/ingest/ingest.routes.js';
import discoverRoutes from '../modules/discover/discover.routes.js';
import reservationRoutes from '../modules/reservation/reservation.routes.js';
import downloadRoutes from '../modules/download/download.routes.js';
import devRoutes from '../modules/dev/dev.routes.js';
import { config } from '../config.js';
import { getLibraryDetail, listLibraries } from '../modules/library/library.service.js';
import { ok } from '../utils/respond.js';

const router = Router();

router.use('/dashboard', dashboardRoutes);
router.use('/libraries', libraryRoutes);
router.use('/media', mediaRoutes);
router.use('/tasks', taskRoutes);
router.use('/settings', settingsRoutes);
router.use('/system', systemRoutes);
router.use('/images', imagesRoutes);
router.use('/metadata', metadataRoutes);
router.use('/missing', missingRoutes);
router.use('/resources', resourceRoutes);
router.use('/cloud', cloudRoutes);
router.use('/transfers', transferRoutes);
router.use('/follow', followRoutes);
// 注意：/collections 已被「扁平媒体库列表」占用，电影合集用 /movie-collections
router.use('/movie-collections', movieCollectionRoutes);
router.use('/ingest', ingestRoutes);
router.use('/discover', discoverRoutes);
router.use('/reservations', reservationRoutes);
router.use('/downloads', downloadRoutes);
// 仅开发环境：联调辅助接口（发布进度模拟等），生产环境不挂载
if (config.env === 'development') router.use('/dev', devRoutes);
router.use('/', eventsRoutes);

// 扁平媒体库列表（跨服务器）
router.get('/collections', (req, res) => {
  ok(res, listLibraries(req.query.serverId || null));
});

router.get('/collections/:id', (req, res) => {
  ok(res, getLibraryDetail(Number(req.params.id)));
});

export default router;
