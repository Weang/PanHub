/**
 * 输入法（IME）组合态下的 ESC 保护。
 *
 * 浏览器里输入中文时，候选窗打开期间按 ESC 的语义是「取消候选/退出输入法」，
 * 但 Element Plus 的 Dialog / Drawer / MessageBox 等都通过 document 的 keydown
 * 监听 ESC 并关闭弹框，导致一次 ESC 同时收起候选窗并关掉弹框。
 *
 * 处理方式：在 window 捕获阶段拦截 keydown，此时事件早于 Element Plus 在
 * document 冒泡阶段的监听器，因此能可靠阻止弹框关闭：
 * 1. 正在组合（compositionstart 之后、compositionend 之前），或事件自身标记
 *    isComposing / keyCode === 229 时，不把 ESC 继续传给组件；
 * 2. 部分浏览器先触发 compositionend 再派发 ESC keydown，为此在组合结束后保留
 *    一个极短的宽限窗口，同样吞掉紧随其后的 ESC。
 * 组合态下不调用 preventDefault，让输入法自己用 ESC 取消候选；宽限窗口内则
 * 阻止默认行为，避免触发浏览器自身的退出全屏等行为。
 */

const GRACE_MS = 120;

let composing = false;
let lastCompositionEndAt = 0;
let installed = false;

function isEscapeEvent(event) {
  return event.key === 'Escape' || event.key === 'Esc' || event.keyCode === 27;
}

export function installImeEscapeGuard() {
  if (installed || typeof window === 'undefined' || typeof document === 'undefined') return;
  installed = true;

  // 捕获阶段监听组合事件，避免被组件内部的 stopPropagation 影响
  document.addEventListener(
    'compositionstart',
    () => {
      composing = true;
    },
    true,
  );
  document.addEventListener(
    'compositionend',
    () => {
      composing = false;
      lastCompositionEndAt = Date.now();
    },
    true,
  );
  // 输入框在组合过程中被关闭/移除时可能收不到 compositionend，失焦时兜底复位
  window.addEventListener('blur', () => {
    if (composing) {
      composing = false;
      lastCompositionEndAt = Date.now();
    }
  });

  window.addEventListener(
    'keydown',
    (event) => {
      if (!isEscapeEvent(event)) return;

      const imeActive = composing || event.isComposing || event.keyCode === 229;
      const justEndedComposition = Date.now() - lastCompositionEndAt < GRACE_MS;

      if (!imeActive && !justEndedComposition) return;

      // 阻止事件到达 document/弹框上的 ESC 监听器
      event.stopImmediatePropagation();
      // 组合态下把 ESC 留给输入法；仅宽限期内的残留 ESC 事件阻止默认行为
      if (!imeActive) event.preventDefault();
    },
    true,
  );
}
