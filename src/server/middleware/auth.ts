import crypto from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { getTokenSecret } from '../config/env.ts';
import { getDb } from '../db/index.ts';
import { AuthUser, UserRole } from '../../types/index.ts';

export interface AuthRequest extends Request {
  user?: AuthUser;
}

interface TokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  exp: number;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, hexHash] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(hexHash, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function signAuthToken(user: AuthUser): string {
  const payload: TokenPayload = {
    sub: user.id,
    email: user.email,
    role: user.role,
    exp: Date.now() + 12 * 60 * 60 * 1000, // 12 hours
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyAuthToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as TokenPayload;
    if (!payload.sub || !payload.exp || payload.exp < Date.now()) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export async function hasAnyAdminUser(): Promise<boolean> {
  const db = await getDb();
  const row = await db.queryOne<{ count: string | number }>(
    "SELECT COUNT(*) as count FROM users WHERE role = 'admin'"
  );
  return Number(row?.count ?? 0) > 0;
}

export async function ensureEnvDemoReviewer(): Promise<void> {
  const demoEmail = process.env.DEMO_USER_EMAIL?.trim().toLowerCase();
  const demoPassword = process.env.DEMO_USER_PASSWORD?.trim();
  if (!demoEmail || !demoEmail.includes('@') || !demoPassword || demoPassword.length < 8) {
    return;
  }

  const db = await getDb();
  const existing = await db.queryOne<{ id: string; role: UserRole }>(
    'SELECT id, role FROM users WHERE email = ?',
    [demoEmail]
  );

  const passwordHash = hashPassword(demoPassword);
  if (!existing) {
    await db.execute(
      `INSERT INTO users (id, email, password_hash, full_name, role)
       VALUES (?, ?, ?, ?, 'reviewer')`,
      [crypto.randomUUID(), demoEmail, passwordHash, 'Client Reviewer']
    );
  } else if (existing.role === 'reviewer') {
    await db.execute('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, existing.id]);
  }
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const payload = verifyAuthToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Invalid or expired session token.' });
    return;
  }

  try {
    const db = await getDb();
    const user = await db.queryOne<AuthUser>(
      'SELECT id, email, full_name, role, created_at FROM users WHERE id = ?',
      [payload.sub]
    );

    if (!user) {
      res.status(401).json({ error: 'User account not found.' });
      return;
    }

    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

export function requireRole(allowedRoles: UserRole[]) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({
        error: `Insufficient permissions. Requires role: ${allowedRoles.join(' or ')}.`,
      });
      return;
    }
    next();
  };
}
