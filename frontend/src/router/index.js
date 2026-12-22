import { createRouter, createWebHistory } from 'vue-router';
import MainLayout from '../layouts/MainLayout.vue';

const routes = [
  {
    path: '/',
    component: MainLayout,
    children: [
      {
        path: '',
        name: 'dashboard',
        component: () => import('../views/DashboardView.vue'),
        meta: { title: '首页', crumb: ['首页'] },
      },
      {
        path: 'libraries',
        name: 'libraries',
        component: () => import('../views/LibrariesView.vue'),
        meta: { title: '媒体服务器', crumb: ['影视库', '媒体服务器'] },
      },
      {
        path: 'libraries/:id',
        name: 'library-detail',
        component: () => import('../views/LibraryDetailView.vue'),
        meta: { title: '服务器详情', crumb: ['影视库', '媒体服务器', '详情'] },
      },
      {
        path: 'media',
        name: 'media',
        component: () => import('../views/MediaView.vue'),
        meta: { title: '影视库', crumb: ['影视库'] },
      },
      {
        path: 'online',
        name: 'online',
        component: () => import('../views/DiscoverLibraryView.vue'),
        meta: { title: '在线影视', crumb: ['影视库', '在线影视'] },
      },
      {
        path: 'online/list',
        name: 'online-list',
        component: () => import('../views/DiscoverListView.vue'),
        meta: { title: '影视榜单', crumb: ['影视库', '在线影视', '榜单'] },
      },
      {
        path: 'resource-search',
        name: 'resource-search',
        component: () => import('../views/ResourceSearchView.vue'),
        meta: { title: '搜索资源', crumb: ['影视库', '搜索资源'] },
      },
      {
        // TMDB 条目详情：与本地详情共用 MediaDetailView（静态段在前，避免被 media/:id 吞掉）
        path: 'media/tmdb/:type(movie|series)/:tmdbId',
        name: 'media-tmdb',
        component: () => import('../views/MediaDetailView.vue'),
        meta: { title: '影视详情', crumb: ['影视库', '详情'] },
      },
      {
        path: 'media/:id',
        name: 'media-detail',
        component: () => import('../views/MediaDetailView.vue'),
        meta: { title: '影视详情', crumb: ['影视库', '详情'] },
      },
      {
        // 旧 TMDB 详情链接重定向到统一的 media 页面
        path: 'discover/:type(movie|series)/:tmdbId',
        redirect: (to) => ({ name: 'media-tmdb', params: { type: to.params.type, tmdbId: to.params.tmdbId } }),
      },
      {
        path: 'missing',
        name: 'missing',
        component: () => import('../views/MissingView.vue'),
        meta: { title: '缺失媒体', crumb: ['影视库', '缺失媒体'] },
      },
      {
        // 电影合集已并入影视库 tab，保留旧链接重定向，避免书签/外部链接 404
        path: 'collections',
        redirect: { name: 'media', query: { type: 'collection' } },
      },
      {
        // 合集缺失已并入「缺失」页 tab，保留旧链接重定向，避免书签 404
        path: 'collections/missing',
        redirect: { name: 'missing', query: { tab: 'collection' } },
      },
      {
        path: 'collections/:id',
        name: 'collection-detail',
        component: () => import('../views/CollectionDetailView.vue'),
        meta: { title: '合集详情', crumb: ['影视库', '电影合集', '详情'] },
      },
      {
        // 旧「搜索影视」入口已合并到在线影视，保留重定向兼容旧链接
        path: 'search',
        redirect: (to) => ({ path: '/online', query: to.query }),
      },
      {
        path: 'cloud',
        name: 'cloud',
        component: () => import('../views/CloudView.vue'),
        meta: { title: '网盘管理', crumb: ['网盘管理'] },
      },
      {
        path: 'follow',
        name: 'follow',
        component: () => import('../views/FollowView.vue'),
        meta: { title: '自动追更', crumb: ['自动追更'] },
      },
      {
        path: 'reservations',
        name: 'reservations',
        component: () => import('../views/ReservationsView.vue'),
        meta: { title: '预定影视', crumb: ['媒体管理', '预定影视'] },
      },
      {
        path: 'tasks',
        name: 'tasks',
        component: () => import('../views/TasksView.vue'),
        meta: { title: '任务中心', crumb: ['任务中心'] },
      },
      {
        path: 'downloads',
        name: 'downloads',
        component: () => import('../views/DownloadsView.vue'),
        meta: { title: '下载管理', crumb: ['下载管理'] },
      },
      {
        path: 'settings',
        name: 'settings',
        component: () => import('../views/SettingsView.vue'),
        meta: { title: '系统设置', crumb: ['系统设置'] },
      },
      { path: ':pathMatch(.*)*', redirect: '/' },
    ],
  },
];

// 列表页同步筛选/页码到 URL 时标记跳过滚动，避免触底加载更多后被拉回顶部
let skipScrollOnce = false;
export function skipNextScroll() {
  skipScrollOnce = true;
}

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior: (to, from, savedPosition) => {
    if (skipScrollOnce) {
      skipScrollOnce = false;
      return false; // 保持当前滚动位置
    }
    // 从详情返回榜单列表页：不自动滚顶，由列表页 onActivated 恢复原滚动位置
    if (to.name === 'online-list' && from.name && from.name !== 'online-list') return false;
    // 浏览器前进/后退恢复历史滚动位置
    if (savedPosition) return savedPosition;
    return { top: 0 };
  },
});

router.afterEach((to) => {
  const title = to.meta?.title;
  document.title = title ? `${title} · PanHub` : 'PanHub · NAS 媒体库管理';
});

export default router;
