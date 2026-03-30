import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";

const DATA_DIR = path.join(process.cwd(), "data");
fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, "studentsafeai.db");
const db = new Database(DB_PATH);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS app_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS processed_messages (
    message_id TEXT PRIMARY KEY,
    processed_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS student_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asked_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pending_approvals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_message_id TEXT NOT NULL,
    student_email_subject TEXT,
    student_question TEXT,
    research_response TEXT NOT NULL,
    parent_message_id TEXT,
    parent_thread_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    approved_at TEXT
  );
`);

// --- migrations for existing databases ---

const columns = db.pragma("table_info(pending_approvals)") as Array<{ name: string }>;
if (!columns.some((col) => col.name === "student_question")) {
  db.exec("ALTER TABLE pending_approvals ADD COLUMN student_question TEXT");
}
if (!columns.some((col) => col.name === "parent_thread_id")) {
  db.exec("ALTER TABLE pending_approvals ADD COLUMN parent_thread_id TEXT");
}

// --- app_state helpers ---

export function getState(key: string): string | undefined {
  const row = db
    .prepare("SELECT value FROM app_state WHERE key = ?")
    .get(key) as { value: string } | undefined;
  return row?.value;
}

export function setState(key: string, value: string): void {
  db.prepare(
    "INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(key, value);
}

// --- inbox persistence ---

export function getInboxId(): string | undefined {
  return getState("inbox_id");
}

export function setInboxId(id: string): void {
  setState("inbox_id", id);
}

// --- deployment timestamp ---

export function getDeploymentTimestamp(): string | undefined {
  return getState("deployment_timestamp");
}

export function setDeploymentTimestamp(isoTimestamp: string): void {
  setState("deployment_timestamp", isoTimestamp);
}

// --- processed messages ---

export function isMessageProcessed(messageId: string): boolean {
  const row = db
    .prepare("SELECT 1 FROM processed_messages WHERE message_id = ?")
    .get(messageId);
  return !!row;
}

export function markMessageProcessed(messageId: string): void {
  db.prepare(
    "INSERT OR IGNORE INTO processed_messages (message_id, processed_at) VALUES (?, ?)"
  ).run(messageId, new Date().toISOString());
}

// --- student question rate limiting ---

export function countQuestionsInWindow(windowMs: number): number {
  const cutoff = new Date(Date.now() - windowMs).toISOString();
  const row = db
    .prepare("SELECT COUNT(*) as cnt FROM student_questions WHERE asked_at > ?")
    .get(cutoff) as { cnt: number };
  return row.cnt;
}

export function getOldestQuestionInWindow(windowMs: number): string | undefined {
  const cutoff = new Date(Date.now() - windowMs).toISOString();
  const row = db
    .prepare("SELECT asked_at FROM student_questions WHERE asked_at > ? ORDER BY asked_at ASC LIMIT 1")
    .get(cutoff) as { asked_at: string } | undefined;
  return row?.asked_at;
}

export function recordStudentQuestion(): void {
  db.prepare("INSERT INTO student_questions (asked_at) VALUES (?)").run(
    new Date().toISOString()
  );
}

// --- pending approvals ---

export function createPendingApproval(
  studentMessageId: string,
  studentEmailSubject: string | null,
  studentQuestion: string,
  researchResponse: string,
  parentMessageId: string | null,
  parentThreadId: string | null
): number {
  const result = db
    .prepare(
      `INSERT INTO pending_approvals (student_message_id, student_email_subject, student_question, research_response, parent_message_id, parent_thread_id, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`
    )
    .run(
      studentMessageId,
      studentEmailSubject,
      studentQuestion,
      researchResponse,
      parentMessageId,
      parentThreadId,
      new Date().toISOString()
    );
  return Number(result.lastInsertRowid);
}

type PendingApproval = {
  id: number;
  student_message_id: string;
  student_email_subject: string | null;
  student_question: string | null;
  research_response: string;
  parent_message_id: string | null;
  parent_thread_id: string | null;
  created_at: string;
};

export function getPendingApprovalByThreadId(threadId: string): PendingApproval | undefined {
  return db
    .prepare(
      "SELECT id, student_message_id, student_email_subject, student_question, research_response, parent_message_id, parent_thread_id, created_at FROM pending_approvals WHERE status = 'pending' AND parent_thread_id = ? LIMIT 1"
    )
    .get(threadId) as PendingApproval | undefined;
}

export function markApproved(id: number): void {
  db.prepare(
    "UPDATE pending_approvals SET status = 'approved', approved_at = ? WHERE id = ?"
  ).run(new Date().toISOString(), id);
}

export function closeDb(): void {
  db.close();
}
