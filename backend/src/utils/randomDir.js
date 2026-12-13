import crypto from 'node:crypto';

/** 网盘根目录下的临时目录：/ + 16 位随机十六进制，避免固定 _inbox/_tmp 目录 */
export function randomTempDir() {
  return `/${crypto.randomBytes(8).toString('hex')}`;
}
