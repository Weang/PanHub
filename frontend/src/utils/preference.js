/** 搜寻偏好：从系统设置读取，提交时写回；三处弹窗共用一套 */
const PREF_KEYS = ['preference.enabled', 'preference.strategy', 'preference.resolution',
  'preference.dolbyVision', 'preference.hdr', 'preference.highFps', 'preference.highBitrate'];

export function prefsFromSettings(settings = []) {
  const byKey = Object.fromEntries((settings || []).map((item) => [item.key, item.value]));
  return {
    enabled: byKey['preference.enabled'] === true || byKey['preference.enabled'] === 'true',
    strategy: byKey['preference.strategy'] === 'space' ? 'space' : 'quality',
    resolution: byKey['preference.resolution'] || '',
    dolbyVision: byKey['preference.dolbyVision'] === true || byKey['preference.dolbyVision'] === 'true',
    hdr: byKey['preference.hdr'] === true || byKey['preference.hdr'] === 'true',
    highFps: byKey['preference.highFps'] === true || byKey['preference.highFps'] === 'true',
    highBitrate: byKey['preference.highBitrate'] === true || byKey['preference.highBitrate'] === 'true',
  };
}

export function prefsToValues(pref = {}) {
  return {
    'preference.enabled': Boolean(pref.enabled),
    'preference.strategy': pref.strategy === 'space' ? 'space' : 'quality',
    'preference.resolution': pref.resolution || '',
    'preference.dolbyVision': Boolean(pref.dolbyVision),
    'preference.hdr': Boolean(pref.hdr),
    'preference.highFps': Boolean(pref.highFps),
    'preference.highBitrate': Boolean(pref.highBitrate),
  };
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
