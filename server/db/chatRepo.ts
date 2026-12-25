import crypto from 'node:crypto';
import type { ChatMessage } from '../types.ts';
import { query } from './connection.ts';

interface ChatRow {
  id: string;
  user_id: string;
  name: string;
  text: string;
  created_at: string;
}

/**
 * Inserts a moderated chat message into PostgreSQL using parameterized SQL (`$1..$5`).
 * Returns the public chat payload (display name only — never email or password_hash).
 */
export async function insertChatMessage(input: {
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt?: string;
}): Promise<ChatMessage> {
  const id = crypto.randomUUID();
  const createdAt = input.createdAt ?? new Date().toISOString();

  await query(
    `INSERT INTO chat_messages (id, user_id, match_id, text, created_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [id, input.userId, input.matchId, input.text, createdAt],
  );

  return {
    id,
    userId: input.userId,
    name: input.userName,
    text: input.text,
    createdAt,
  };
}

/**
 * Returns the latest `limit` chat messages for a match ordered oldest-first
 * so chat UIs render naturally top-to-bottom.
 *
 * Uses `ORDER BY c.created_at DESC, c.id DESC LIMIT $2` so ties within the
 * same millisecond keep deterministic ordering, then reverses to oldest-first.
 *
 * Privacy guarantee: selects `u.name` only — NEVER `u.email` or `u.password_hash`.
 */
export async function getRecentChatMessages(
  matchId: string,
  limit: number,
): Promise<ChatMessage[]> {
  const result = await query<ChatRow>(
    `SELECT
       c.id AS id,
       c.user_id AS user_id,
       u.name AS name,
       c.text AS text,
       c.created_at AS created_at
     FROM chat_messages c
     INNER JOIN users u ON u.id = c.user_id
     WHERE c.match_id = $1
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT $2`,
    [matchId, limit],
  );

  return result.rows.reverse().map((row) => ({
    id: row.id,
    userId: row.user_id,
    name: row.name,
    text: row.text,
    createdAt: row.created_at,
  }));
}
