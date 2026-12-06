import type { Context, Next } from 'hono';

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PBKDF2_ITERATIONS = 100_000;
const encoder = new TextEncoder();

export interface AdminTokenPayload {
  sub: number;
  email: string;
  name: string;
  exp: number;
}

export interface AppVariables {
  admin: AdminTokenPayload;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64UrlEncode(data: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < data.length; i += 1) {
    binary += String.fromCharCode(data[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str: string): Uint8Array | null {
  try {
    const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function derivePbkdf2(
  password: string,
  salt: Uint8Array,
  iterations: number
): Promise<Uint8Array> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt,
      iterations,
    },
    keyMaterial,
    256
  );
  return new Uint8Array(bits);
}

/**
 * Hashes a password with PBKDF2-SHA256 for storage in D1.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const derived = await derivePbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2:${PBKDF2_ITERATIONS}:${bytesToHex(salt)}:${bytesToHex(derived)}`;
}

/**
 * Verifies a plaintext password against a stored PBKDF2 hash.
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(':');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);
  if (!Number.isInteger(iterations) || iterations <= 0 || !salt || !expected) return false;

  const derived = await derivePbkdf2(password, salt, iterations);
  return constantTimeEqual(derived, expected);
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

/**
 * Signs an HMAC-SHA256 bearer token for admin authentication.
 */
export async function signAdminToken(
  user: { id: number; email: string; name: string },
  secret: string
): Promise<string> {
  const payload: AdminTokenPayload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const encodedPayload = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(encodedPayload));
  return `${encodedPayload}.${base64UrlEncode(new Uint8Array(sig))}`;
}

/**
 * Verifies an admin bearer token and checks its expiration.
 */
export async function verifyAdminToken(
  token: string,
  secret: string
): Promise<AdminTokenPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, encodedSig] = parts;

  const sigBytes = base64UrlDecode(encodedSig);
  if (!sigBytes) return null;

  const key = await importHmacKey(secret);
  const isValid = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes,
    encoder.encode(encodedPayload)
  );
  if (!isValid) return null;

  const payloadBytes = base64UrlDecode(encodedPayload);
  if (!payloadBytes) return null;

  try {
    const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as AdminTokenPayload;
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

/**
 * Compares two strings in fixed constant time using SHA-256 digests.
 */
export async function timingSafeStringEqual(a: string, b: string): Promise<boolean> {
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  return constantTimeEqual(new Uint8Array(digestA), new Uint8Array(digestB));
}

/**
 * Ensures the configured admin user exists in D1 and stays synced with ADMIN_PASSWORD.
 */
export async function syncConfiguredAdmin(
  env: Env,
  email: string,
  password: string
): Promise<{ id: number; email: string; name: string }> {
  const normalizedEmail = email.trim().toLowerCase();
  const existing = await env.DB.prepare(
    'SELECT id, email, password_hash, name FROM admin_users WHERE email = ?'
  )
    .bind(normalizedEmail)
    .first<{ id: number; email: string; password_hash: string; name: string }>();

  if (!existing) {
    const passwordHash = await hashPassword(password);
    const created = await env.DB.prepare(
      `INSERT INTO admin_users (email, password_hash, name)
       VALUES (?, ?, ?)
       RETURNING id, email, name`
    )
      .bind(normalizedEmail, passwordHash, 'Administrador beadi')
      .first<{ id: number; email: string; name: string }>();
    return created!;
  }

  if (!(await verifyPassword(password, existing.password_hash))) {
    const newHash = await hashPassword(password);
    await env.DB.prepare('UPDATE admin_users SET password_hash = ? WHERE id = ?')
      .bind(newHash, existing.id)
      .run();
  }

  return {
    id: existing.id,
    email: existing.email,
    name: existing.name,
  };
}

function getAuthSecret(env: Env): string {
  return env.AUTH_SECRET || 'beadi-local-dev-secret-change-in-production-2026';
}

/**
 * Hono middleware that requires a valid admin Bearer token.
 */
export async function requireAdmin(
  c: Context<{ Bindings: Env; Variables: AppVariables }>,
  next: Next
): Promise<Response | void> {
  const authHeader = c.req.header('Authorization');
  const bearerToken =
    authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

  if (!bearerToken) {
    return c.json({ error: 'No autorizado. Inicia sesión como administrador.' }, 401);
  }

  const payload = await verifyAdminToken(bearerToken, getAuthSecret(c.env));
  if (!payload) {
    return c.json({ error: 'Sesión inválida o expirada.' }, 401);
  }

  c.set('admin', payload);
  await next();
}

export { getAuthSecret };
