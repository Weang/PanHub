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
        meta: { title: '媒体库', crumb: ['媒体库', '全部媒体库'] },
      },
      {
        path: 'libraries/:id',
        name: 'library-detail',
        component: () => import('../views/LibraryDetailView.vue'),
        meta: { title: '媒体库详情', crumb: ['媒体库', '详情'] },
      },
      {
        path: 'media',
        name: 'media',
        component: () => import('../views/MediaView.vue'),
        meta: { title: '影视库', crumb: ['媒体库', '影视'] },
      },
      {
        path: 'media/:id',
        name: 'media-detail',
        component: () => import('../views/MediaDetailView.vue'),
        meta: { title: '影视详情', crumb: ['媒体库', '详情'] },
      },
      {
        path: 'missing',
        name: 'missing',
        component: () => import('../views/MissingView.vue'),
        meta: { title: '缺失剧集', crumb: ['媒体库', '缺失剧集'] },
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
