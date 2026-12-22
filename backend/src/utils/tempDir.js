/** 网盘根目录下唯一的固定暂存目录。所有转存都直接落在这里，不再创建随机子目录。 */
export const TEMP_DIR_NAME = 'PanHub临时转存';
export const TEMP_STAGING_PATH = `/${TEMP_DIR_NAME}`;

/** 兼容旧调用名：返回固定暂存路径（与 TEMP_STAGING_PATH 同值） */
export function tempStagingPath() {
  return TEMP_STAGING_PATH;
}
