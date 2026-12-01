import { GOOGLE_SCOPES, getClientId } from './config.js';

let tokenClient = null;
let accessToken = null;
let tokenExpiresAt = 0;
let pendingResolver = null;
let pendingRejecter = null;

function waitForGis(timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    if (window.google?.accounts?.oauth2) {
      resolve();
      return;
    }
    const start = Date.now();
    const timer = setInterval(() => {
      if (window.google?.accounts?.oauth2) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error('Google Identity Services script failed to load. Check your internet connection.'));
      }
    }, 100);
  });
}

export async function initAuth() {
  const clientId = getClientId();
  if (!clientId) {
    throw new Error('Google OAuth Client ID is not configured.');
  }
  await waitForGis();
  tokenClient = window.google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: GOOGLE_SCOPES,
    callback: (response) => {
      if (response.error) {
        const err = new Error(response.error_description || response.error || 'Google authorization failed.');
        if (pendingRejecter) {
          const rej = pendingRejecter;
          pendingResolver = null;
          pendingRejecter = null;
          rej(err);
        }
        return;
      }
      accessToken = response.access_token;
      const expiresInSec = Number(response.expires_in || 3600);
      // Refresh 2 minutes early
      tokenExpiresAt = Date.now() + Math.max(60, expiresInSec - 120) * 1000;
      if (pendingResolver) {
        const res = pendingResolver;
        pendingResolver = null;
        pendingRejecter = null;
        res(accessToken);
      }
    },
    error_callback: (err) => {
      const error = new Error(err?.message || 'Google sign-in popup was closed or blocked.');
      if (pendingRejecter) {
        const rej = pendingRejecter;
        pendingResolver = null;
        pendingRejecter = null;
        rej(error);
      }
    }
  });
}

export function hasValidToken() {
  return Boolean(accessToken && Date.now() < tokenExpiresAt);
}

export function requestAccessToken({ prompt = '' } = {}) {
  return new Promise(async (resolve, reject) => {
    try {
      if (!tokenClient) {
        await initAuth();
      }
      pendingResolver = resolve;
      pendingRejecter = reject;
      tokenClient.requestAccessToken({ prompt });
    } catch (err) {
      pendingResolver = null;
      pendingRejecter = null;
      reject(err);
    }
  });
}

export async function getValidAccessToken() {
  if (hasValidToken()) {
    return accessToken;
  }
  // Attempt silent refresh first
  return await requestAccessToken({ prompt: '' });
}

export function revokeToken() {
  if (accessToken && window.google?.accounts?.oauth2) {
    window.google.accounts.oauth2.revoke(accessToken, () => {});
  }
  accessToken = null;
  tokenExpiresAt = 0;
}
