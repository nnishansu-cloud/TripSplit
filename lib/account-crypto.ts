const utf8 = new TextEncoder();
export const randomToken = () => toHex(crypto.getRandomValues(new Uint8Array(32)));
function toHex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function hashToken(token: string) {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(token))));
}
export const encodeBytes = (bytes: Uint8Array) => {
  let result = '';
  for (let i = 0; i < bytes.length; i += 8192) result += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(result);
};
export const decodeBytes = (value: string) => Uint8Array.from(atob(value), character => character.charCodeAt(0));

async function importKey(secret: string) {
  if (!/^[a-f0-9]{64}$/.test(secret)) throw new Error('Account backup key is not configured.');
  return crypto.subtle.importKey('raw', Uint8Array.from(secret.match(/../g)!, x => parseInt(x, 16)), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function sealBackup(secret: string, account: string, revision: number, document: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8.encode(account + ':' + revision) }, await importKey(secret), utf8.encode(document));
  return encodeBytes(iv) + '.' + encodeBytes(new Uint8Array(ciphertext));
}
export async function openBackup(secret: string, account: string, revision: number, document: string) {
  const [iv, ciphertext] = document.split('.');
  const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decodeBytes(iv), additionalData: utf8.encode(account + ':' + revision) }, await importKey(secret), decodeBytes(ciphertext));
  return new TextDecoder().decode(data);
}
