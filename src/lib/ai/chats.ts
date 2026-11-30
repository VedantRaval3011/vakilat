import "server-only";
import type { UIMessage } from "ai";
import { getDb } from "@/lib/db";
import { todayInIndia } from "@/lib/desk/format";

export type ChatTool = "vidhi";

export type ChatSummary = { id: string; title: string; tool: ChatTool; pinned: boolean; updatedAt: string };

type ChatRow = { id: string; title: string; tool: ChatTool; messages: string; pinned: number; updated_at: string };

export const isChatId = (id: string) => /^[A-Za-z0-9_-]{8,64}$/.test(id);

export async function listChats(userId: string, tool?: ChatTool, limit = 100): Promise<ChatSummary[]> {
  const columns = "id, title, tool, pinned, updated_at";
  const order = "ORDER BY pinned DESC, updated_at DESC LIMIT ?";
  const rows = (
    tool
      ? await getDb().prepare(`SELECT ${columns} FROM chats WHERE user_id = ? AND tool = ? ${order}`).all(userId, tool, limit)
      : await getDb().prepare(`SELECT ${columns} FROM chats WHERE user_id = ? ${order}`).all(userId, limit)
  ) as unknown as Omit<ChatRow, "messages">[];
  return rows.map((r) => ({ id: r.id, title: r.title, tool: r.tool, pinned: r.pinned === 1, updatedAt: r.updated_at }));
}

export async function loadChat<M extends UIMessage = UIMessage>(userId: string, id: string): Promise<M[] | null> {
  const row = await getDb().prepare("SELECT messages FROM chats WHERE id = ? AND user_id = ?").get(id, userId) as
    | Pick<ChatRow, "messages">
    | undefined;
  return row ? (JSON.parse(row.messages) as M[]) : null;
}

/** Returns false if the id belongs to another user. */
export async function saveChat(userId: string, id: string, tool: ChatTool, messages: UIMessage[]): Promise<boolean> {
  const db = getDb();
  const owner = await db.prepare("SELECT user_id FROM chats WHERE id = ?").get(id) as { user_id: string } | undefined;
  if (owner && owner.user_id !== userId) return false;
  const now = new Date().toISOString();
  if (owner) {
    await db.prepare("UPDATE chats SET messages = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(messages), now, id);
  } else {
    await db.prepare("INSERT INTO chats (id, user_id, tool, title, messages, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      id,
      userId,
      tool,
      titleFrom(messages),
      JSON.stringify(messages),
      now,
      now,
    );
  }
  return true;
}

export async function removeChat(userId: string, id: string) {
  // Ratings are removed explicitly so this doesn't depend on foreign-key cascades.
  await getDb().batch([
    ["DELETE FROM answer_ratings WHERE chat_id = ? AND user_id = ?", id, userId],
    ["DELETE FROM chats WHERE id = ? AND user_id = ?", id, userId],
  ]);
}

export async function setChatPinned(userId: string, id: string, pinned: boolean) {
  await getDb().prepare("UPDATE chats SET pinned = ? WHERE id = ? AND user_id = ?").run(pinned ? 1 : 0, id, userId);
}

function titleFrom(messages: UIMessage[]) {
  const first = messages.find((m) => m.role === "user");
  const text = first?.parts.map((p) => (p.type === "text" ? p.text : "")).join(" ").replace(/\s+/g, " ").trim() || "New conversation";
  return text.length > 80 ? `${text.slice(0, 77)}…` : text;
}

export async function usageToday(userId: string) {
  const row = await getDb().prepare("SELECT count, deep FROM ai_usage WHERE user_id = ? AND day = ?").get(userId, todayInIndia()) as
    | { count: number; deep: number }
    | undefined;
  return { total: row?.count ?? 0, deep: row?.deep ?? 0 };
}

export async function recordUsage(userId: string, { deep = false } = {}) {
  const d = deep ? 1 : 0;
  await getDb()
    .prepare(
      "INSERT INTO ai_usage (user_id, day, count, deep) VALUES (?, ?, 1, ?) ON CONFLICT (user_id, day) DO UPDATE SET count = count + 1, deep = deep + ?",
    )
    .run(userId, todayInIndia(), d, d);
}

/** Returns false if the chat isn't the user's. */
export async function rateAnswer(userId: string, chatId: string, messageId: string, rating: -1 | 0 | 1, comment?: string) {
  const db = getDb();
  if (!await db.prepare("SELECT 1 FROM chats WHERE id = ? AND user_id = ?").get(chatId, userId)) return false;
  if (rating === 0) {
    await db.prepare("DELETE FROM answer_ratings WHERE user_id = ? AND message_id = ?").run(userId, messageId);
  } else {
    await db.prepare(
      `INSERT INTO answer_ratings (user_id, chat_id, message_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, message_id) DO UPDATE SET rating = excluded.rating, comment = excluded.comment, created_at = excluded.created_at`,
    ).run(userId, chatId, messageId, rating, comment ?? null, new Date().toISOString());
  }
  return true;
}

export async function chatRatings(userId: string, chatId: string): Promise<Record<string, 1 | -1>> {
  const rows = await getDb().prepare("SELECT message_id, rating FROM answer_ratings WHERE user_id = ? AND chat_id = ?").all(userId, chatId) as {
    message_id: string;
    rating: 1 | -1;
  }[];
  return Object.fromEntries(rows.map((r) => [r.message_id, r.rating]));
}
