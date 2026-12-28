'use strict';
/** 敏感密钥拆分/合并（纯逻辑可单测）：明文存储只留非敏感字段，密钥进 Keychain */
function splitSettingsSecrets(settings) {
  const s = { ...(settings || {}) };
  const secrets = {};
  if (s.aiApiKey) { secrets.aiApiKey = s.aiApiKey; }
  s.aiApiKey = '';
  if (Array.isArray(s.ttsConfigs)) {
    secrets.ttsTokens = {};
    s.ttsConfigs = s.ttsConfigs.map(c => {
      if (c && c.token) secrets.ttsTokens[c.id] = c.token;
      return { ...c, token: '' };
    });
    if (!Object.keys(secrets.ttsTokens).length) delete secrets.ttsTokens;
  }
  if (Array.isArray(s.customSources)) {
    secrets.sourceHeaders = {};
    s.customSources = s.customSources.map(c => {
      if (c && c.headerValue) secrets.sourceHeaders[c.id] = c.headerValue;
      return { ...c, headerValue: '' };
    });
    if (!Object.keys(secrets.sourceHeaders).length) delete secrets.sourceHeaders;
  }
  return { plain: s, secrets };
}
function mergeSettingsSecrets(settings, secrets) {
  const s = { ...(settings || {}) };
  const sec = secrets || {};
  if (sec.aiApiKey) s.aiApiKey = sec.aiApiKey;
  if (Array.isArray(s.ttsConfigs) && sec.ttsTokens) {
    s.ttsConfigs = s.ttsConfigs.map(c => ({ ...c, token: c.token || sec.ttsTokens[c.id] || '' }));
  }
  if (Array.isArray(s.customSources) && sec.sourceHeaders) {
    s.customSources = s.customSources.map(c => ({ ...c, headerValue: c.headerValue || sec.sourceHeaders[c.id] || '' }));
  }
  return s;
}
function hasPlainSecrets(settings) {
  const { secrets } = splitSettingsSecrets(settings);
  return Object.keys(secrets).length > 0;
}
function splitSyncSecrets(state) {
  const s = { ...(state || {}) };
  const secrets = {};
  if (s.token) secrets.token = s.token;
  if (s.refreshToken) secrets.refreshToken = s.refreshToken;
  s.token = ''; s.refreshToken = '';
  return { plain: s, secrets };
}
function mergeSyncSecrets(state, secrets) {
  const s = { ...(state || {}) };
  if (secrets && secrets.token) s.token = secrets.token;
  if (secrets && secrets.refreshToken) s.refreshToken = secrets.refreshToken;
  return s;
}
module.exports = { splitSettingsSecrets, mergeSettingsSecrets, hasPlainSecrets, splitSyncSecrets, mergeSyncSecrets };
