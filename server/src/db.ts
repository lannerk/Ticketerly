import mysql from 'mysql2/promise';

export const pool = mysql.createPool({
  host: process.env.DB_HOST ?? 'mysql',
  port: Number(process.env.DB_PORT ?? 3306),
  user: process.env.DB_USER ?? 'ticket',
  password: process.env.DB_PASSWORD ?? '',
  database: process.env.DB_NAME ?? 'ticket',
  waitForConnections: true,
  connectionLimit: 10,
  timezone: '+08:00',
  charset: 'utf8mb4',
  dateStrings: true,
  // MySQL 8.4 默认 caching_sha2_password；容器网内没 TLS，取公钥是必要的一步
  allowPublicKeyRetrieval: true,
});

export type Row = Record<string, any>;

export async function q<T = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
  const [rows] = await pool.query(sql, params);
  return rows as T[];
}

export async function one<T = Row>(sql: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(sql, params);
  return rows[0] ?? null;
}

export async function exec(sql: string, params: unknown[] = []) {
  const [res] = await pool.execute(sql, params);
  return res as mysql.ResultSetHeader;
}

export async function tx<T>(fn: (conn: mysql.PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const out = await fn(conn);
    await conn.commit();
    return out;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}
