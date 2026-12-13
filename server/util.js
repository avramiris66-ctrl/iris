import crypto from 'node:crypto';

export const now = () => Date.now();

export const newId = (prefix) => `${prefix}_${crypto.randomBytes(9).toString('base64url')}`;

export const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));

export const round2 = (value) => Math.round(value * 100) / 100;

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function matchCode() {
  let code = '';
  for (let i = 0; i < 5; i += 1) {
    code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

export function hashPin(pin) {
  return crypto.createHash('sha256').update(`arena::${String(pin)}`).digest('hex');
}

export function newToken() {
  return crypto.randomBytes(24).toString('hex');
}

export function asNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
