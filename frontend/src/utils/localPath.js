/**
 * 本地下载目录输入的纯校验逻辑。
 *
 * 手填时只做格式校验，不显示虚假的「已验证」；路径真实性由「选择文件夹」弹框浏览服务端目录保证。
 */
export const DIR_PATH_HINT =
  '填写 PanHub 运行环境内可访问的绝对路径（如 /media/movies），或点「选择文件夹」浏览选择。Docker 部署时请选容器内路径（已挂载进来的目录）。';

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
    message: '请填写绝对路径：以 / 开头（Docker 容器内路径），或 Windows 盘符如 D:\\媒体。也可点「选择文件夹」浏览选择。',
  };
}
