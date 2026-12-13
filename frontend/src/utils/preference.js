/**
 * 搜寻偏好：6 个画质勾选项，勾选状态本地缓存（localStorage），同时写回后端设置供选优使用。
 * 三处弹窗（入库 / 补缺失集 / 追更）共用一套。
 */
const PREF_KEYS = [
  'preference.resolution1080p', 'preference.resolution4k',
  'preference.dolbyVision', 'preference.hdr', 'preference.highFps', 'preference.highBitrate',
];
const LOCAL_KEY = 'panhub-search-preference';

const DEFAULTS = {
  resolution1080p: false,
  resolution4k: false,
  dolbyVision: false,
  hdr: false,
  highFps: false,
  highBitrate: false,
};

function asBool(value) {
  return value === true || value === 'true';
}

/** 从 localStorage 读本地缓存；无缓存时回退到后端设置数组 */
export function prefsFromSettings(settings = []) {
  try {
    const cached = localStorage.getItem(LOCAL_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (parsed && typeof parsed === 'object') {
        return { ...DEFAULTS, ...Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, asBool(parsed[k])])) };
      }
    }
  } catch {
    // localStorage 不可用（隐私模式等）则回退设置
  }
  const byKey = Object.fromEntries((settings || []).map((item) => [item.key, item.value]));
  return {
    resolution1080p: asBool(byKey['preference.resolution1080p']),
    resolution4k: asBool(byKey['preference.resolution4k']),
    dolbyVision: asBool(byKey['preference.dolbyVision']),
    hdr: asBool(byKey['preference.hdr']),
    highFps: asBool(byKey['preference.highFps']),
    highBitrate: asBool(byKey['preference.highBitrate']),
  };
}

/** 写本地缓存，并返回可提交给后端 settings.update 的 values（6 个 key） */
export function prefsToValues(pref = {}) {
  const next = Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, Boolean(pref[k])]));
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(next));
  } catch {
    // 忽略本地缓存写入失败，不影响写回后端
  }
  return Object.fromEntries(PREF_KEYS.map((key) => [key, next[key.slice('preference.'.length)]]));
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
