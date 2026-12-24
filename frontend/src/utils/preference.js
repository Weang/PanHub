/**
 * 搜寻偏好选项与选择逻辑提示。
 * 偏好统一在「系统设置 → 搜寻偏好」配置，勾选框直接对应偏好.* 布尔设置项；
 * 勾选 = 优先加分（找不到时退回其它合适资源），未勾选杜比视界 = 排除杜比视界资源。
 */
export const QUALITY_OPTIONS = [
  { key: 'resolution1080p', label: '1080P' },
  { key: 'resolution4k', label: '4K' },
  { key: 'dolbyVision', label: '杜比视界' },
  { key: 'hdr', label: 'HDR' },
  { key: 'highFps', label: '高帧率' },
  { key: 'highBitrate', label: '高码率' },
];

/** 根据勾选状态生成「会怎么选资源」的提示文字 */
export function preferenceHint(prefs = {}) {
  const checked = QUALITY_OPTIONS.filter((opt) => Boolean(prefs[opt.key])).map((opt) => opt.label);
  const lines = [];
  if (checked.length) {
    lines.push(`优先选择：${checked.join('、')}。勾选的画质为优先加分项；若已搜到的资源里没有完全匹配的，会在其中挑最合适的一个，不会因此放弃补齐。`);
  } else {
    lines.push('未勾选优先画质：按匹配度、覆盖度等条件在已搜到的资源中挑最合适的一个。');
  }
  if (!prefs.dolbyVision) {
    lines.push('未勾选杜比视界：自动排除含杜比视界（Dolby Vision / DV）的资源；勾选后可优先选择，且不再排除。');
  } else {
    lines.push('已勾选杜比视界：含杜比视界的资源优先，没有时也会从其它合适资源中选择。');
  }
  if (prefs.blockCamVersion) {
    lines.push('已开启屏蔽 TC / 枪版：搜索时过滤影院偷拍版本。');
  }
  return lines;
}

/** 记住上次自定义选择的网盘账号（下次添加入库自动选中） */
const LAST_ACCOUNT_KEY = 'panhub-last-transfer-account';
export function getLastAccountId() {
  const value = localStorage.getItem(LAST_ACCOUNT_KEY);
  return value ? Number(value) || null : null;
}
export function rememberAccount(id) {
  if (id) localStorage.setItem(LAST_ACCOUNT_KEY, String(id));
}
