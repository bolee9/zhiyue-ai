import * as SecureStore from 'expo-secure-store';

/** Keychain（iOS）/ Keystore（Android）安全存储；不可用时返回 null 由调用方降级 */
export async function secureGetJson(key) {
  try {
    if (!(await SecureStore.isAvailableAsync())) return null;
    const raw = await SecureStore.getItemAsync(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}
export async function secureSetJson(key, value) {
  try {
    if (!(await SecureStore.isAvailableAsync())) return false;
    if (!value || !Object.keys(value).length) {
      await SecureStore.deleteItemAsync(key).catch(() => {});
      return true;
    }
    await SecureStore.setItemAsync(key, JSON.stringify(value));
    return true;
  } catch (e) { return false; }
}
export const SETTINGS_SECRETS_KEY = 'zhiyue.secrets.settings.v1';
export const SYNC_SECRETS_KEY = 'zhiyue.secrets.sync.v1';
