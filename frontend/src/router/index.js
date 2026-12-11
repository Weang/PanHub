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
        meta: { title: '在线影音库', crumb: ['影视库', '在线影音库'] },
      },
      {
        path: 'media/:id',
        name: 'media-detail',
        component: () => import('../views/MediaDetailView.vue'),
        meta: { title: '影视详情', crumb: ['影视库', '详情'] },
      },
      {
        // TMDB 影视详情：本地未入库时使用，提供「添加入库」
        path: 'discover/:type(movie|series)/:tmdbId',
        name: 'discover',
        component: () => import('../views/DiscoverView.vue'),
        meta: { title: '影视详情', crumb: ['影视库', 'TMDB 详情'] },
      },
      {
        path: 'missing',
        name: 'missing',
        component: () => import('../views/MissingView.vue'),
        meta: { title: '缺失剧集', crumb: ['影视库', '缺失剧集'] },
      },
      {
        path: 'collections',
        name: 'collections',
        component: () => import('../views/CollectionsView.vue'),
        meta: { title: '电影合集', crumb: ['影视库', '电影合集'] },
      },
      {
        path: 'collections/missing',
        name: 'collection-missing',
        component: () => import('../views/CollectionMissingView.vue'),
        meta: { title: '合集中缺失的电影', crumb: ['影视库', '电影合集', '缺失电影'] },
      },
      {
        path: 'collections/:id',
        name: 'collection-detail',
        component: () => import('../views/CollectionDetailView.vue'),
        meta: { title: '合集详情', crumb: ['影视库', '电影合集', '详情'] },
      },
      {
        path: 'search',
        name: 'search',
        component: () => import('../views/ResourceSearchView.vue'),
        meta: { title: '资源搜索', crumb: ['资源搜索'] },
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
        path: 'tasks',
        name: 'tasks',
        component: () => import('../views/TasksView.vue'),
        meta: { title: '任务中心', crumb: ['任务中心'] },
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

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
});

router.afterEach((to) => {
  const title = to.meta?.title;
  document.title = title ? `${title} · PanHub` : 'PanHub · NAS 媒体库管理';
});

export default router;
