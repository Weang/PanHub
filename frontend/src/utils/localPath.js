/**
 * 本地下载目录输入的纯校验逻辑。
 *
 * 重要：这里只做格式校验，不验证路径在运行环境里是否真实存在或可写。
 * 浏览器无法拿到宿主机/容器内的绝对路径，服务端也不应通过前端暴露任意路径探测能力。
 * 因此界面必须明确说明「仅校验格式」，不能显示虚假的「已验证」。
 */
export const DIR_PATH_HINT =
  '填写 PanHub 运行环境内可访问的绝对路径（如 /media/movies）。Docker 部署时请填容器内路径，而不是浏览器或宿主机看到的路径。';

export function validateLocalDirPath(value) {
  const raw = String(value ?? '');
  const text = raw.trim();
  if (!text) {
    return { state: 'empty', valid: true, message: '留空表示不设置，下载时仍可在入库弹窗临时填写。' };
  }
  if (/[\u0000-\u001f]/.test(text)) {
    return { state: 'invalid', valid: false, message: '路径不能包含换行或控制字符。' };
  }
  const posix = text.startsWith('/');
  const windows = /^[A-Za-z]:[\\/]/.test(text) || /^\\\\[^\\]+\\[^\\]+/.test(text);
  if (posix || windows) {
    return {
      state: 'valid',
      valid: true,
      message: '格式正确；仅校验格式，不验证路径是否存在或可写。',
    };
  }
  return {
    state: 'invalid',
    valid: false,
    message: '请填写绝对路径：以 / 开头（Docker 容器内路径），或 Windows 盘符如 D:\\媒体。浏览器选中的目录名不是绝对路径。',
  };
}
