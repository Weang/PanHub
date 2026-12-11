import { onBeforeUnmount, onMounted, ref } from 'vue';

/** 响应式断点判断（用于分页等需要感知视口的组件） */
export function useIsMobile(query = '(max-width: 900px)') {
  const isMobile = ref(false);
  let mediaQuery = null;

  const update = () => {
    if (mediaQuery) isMobile.value = mediaQuery.matches;
  };

  onMounted(() => {
    mediaQuery = window.matchMedia(query);
    update();
    mediaQuery.addEventListener('change', update);
  });

  onBeforeUnmount(() => {
    mediaQuery?.removeEventListener('change', update);
  });

  return isMobile;
}
