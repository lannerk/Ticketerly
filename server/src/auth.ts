import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { one } from './db.ts';

export const JWT_SECRET = process.env.JWT_SECRET ?? 'dev-only-secret';
const AGENT_PREFIX = 'tkp_';

export interface Actor {
  userId: number;
  kind: 'human' | 'agent';
  username: string;
  nickname: string;
  /** agent token 带上的项目，人类为 null */
  projectId: number | null;
  seatKey: string | null;
  agentId: number | null;
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string | null): boolean {
  if (!stored) return false;
  const [scheme, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const got = scryptSync(password, salt, 64);
  const want = Buffer.from(hash, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

export function signToken(userId: number): string {
  return jwt.sign({ sub: userId }, JWT_SECRET, { expiresIn: '7d' });
}

export function verifyToken(token: string): number | null {
  try {
    const payload = jwt.verify(token, JWT_SECRET) as { sub?: number };
    return typeof payload.sub === 'number' ? payload.sub : null;
  } catch {
    return null;
  }
}

export async function actorFromBearer(header?: string): Promise<Actor | null> {
  if (!header?.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token) return null;

  if (token.startsWith(AGENT_PREFIX)) {
    const row = await one<{
      agent_id: number; project_id: number; seat_key: string;
      user_id: number; username: string; nickname: string;
    }>(
      `SELECT a.id AS agent_id, a.project_id, a.seat_key,
              u.id AS user_id, u.username, u.nickname
         FROM project_agent a JOIN app_user u ON u.id = a.actor_user_id
        WHERE a.token_hash = ? AND a.revoked_at IS NULL`,
      [sha256(token)],
    );
    if (!row) return null;
    // 记录最近使用（失败不影响请求）
    await one('UPDATE project_agent SET last_used_at = NOW() WHERE id = ?', [row.agent_id]).catch(() => null);
    return {
      userId: row.user_id, kind: 'agent', username: row.username, nickname: row.nickname,
      projectId: row.project_id, seatKey: row.seat_key, agentId: row.agent_id,
    };
  }

  const userId = verifyToken(token);
  if (!userId) return null;
  const user = await one<{ id: number; username: string; nickname: string; kind: 'human' | 'agent' }>(
    'SELECT id, username, nickname, kind FROM app_user WHERE id = ? AND status = "active"',
    [userId],
  );
  if (!user) return null;
  return { userId: user.id, kind: user.kind, username: user.username, nickname: user.nickname, projectId: null, seatKey: null, agentId: null };
}
