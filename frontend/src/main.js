import { createApp } from 'vue';
import { createPinia } from 'pinia';
import ElementPlus from 'element-plus';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import 'element-plus/dist/index.css';
import 'element-plus/theme-chalk/dark/css-vars.css';

import App from './App.vue';
import router from './router/index.js';
import './styles/index.css';
import { installImeEscapeGuard } from './utils/imeEscapeGuard.js';

// 全局拦截输入法候选状态下的 ESC，避免同时关闭弹框
installImeEscapeGuard();

const app = createApp(App);
app.use(createPinia());
app.use(router);
app.use(ElementPlus, { locale: zhCn });
app.mount('#app');
