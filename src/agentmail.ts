import { randomUUID } from "node:crypto";
import { AgentMailClient } from "agentmail";
import { config } from "./config.js";
import { getInboxId, setInboxId, getDeploymentTimestamp, setDeploymentTimestamp } from "./db.js";

const client = new AgentMailClient({
  apiKey: config.AGENT_MAIL_API_KEY,
});

interface Inbox {
  inboxId: string;
  email: string;
}

export async function initInbox(): Promise<Inbox> {
  // Check if we have a saved inbox ID
  const savedId = getInboxId();
  if (savedId) {
    try {
      const inbox = await client.inboxes.get(savedId);
      console.log(`Recovered existing inbox: ${inbox.email}`);

      // Backfill deployment timestamp for upgrades from older versions
      if (!getDeploymentTimestamp()) {
        setDeploymentTimestamp(new Date().toISOString());
      }

      return { inboxId: inbox.inboxId, email: inbox.email };
    } catch {
      console.log("Saved inbox no longer exists, creating new one...");
    }
  }

  // Record deployment timestamp before creating inbox
  setDeploymentTimestamp(new Date().toISOString());

  // Use a unique clientId so each fresh deployment gets its own inbox
  const inbox = await client.inboxes.create({
    clientId: `studentsafeai-${randomUUID()}`,
    displayName: "StudentSafeAI",
  });

  setInboxId(inbox.inboxId);
  console.log(`Created new inbox: ${inbox.email}`);
  return { inboxId: inbox.inboxId, email: inbox.email };
}

export interface SentMessage {
  messageId: string;
  threadId: string;
}

export async function sendEmail(
  inboxId: string,
  to: string,
  subject: string,
  text: string,
  html?: string
): Promise<SentMessage> {
  const msg = await client.inboxes.messages.send(inboxId, {
    to,
    subject,
    text,
    ...(html ? { html } : {}),
  });
  return { messageId: msg.messageId, threadId: msg.threadId };
}

export interface IncomingMessage {
  messageId: string;
  from: string;
  subject: string;
  body: string;
  threadId?: string;
}

export async function listMessages(
  inboxId: string,
  after?: Date
): Promise<IncomingMessage[]> {
  // list() returns MessageItem which lacks text/extractedText,
  // so we fetch the full message for each to get the body.
  const res = await client.inboxes.messages.list(inboxId, {
    limit: 50,
    ...(after ? { after } : {}),
  });
  const messages: IncomingMessage[] = [];

  for (const item of res.messages ?? []) {
    const full = await client.inboxes.messages.get(inboxId, item.messageId);
    messages.push({
      messageId: full.messageId,
      from: extractEmailAddress(full.from),
      subject: full.subject ?? "",
      body: full.extractedText ?? full.text ?? "",
      threadId: full.threadId,
    });
  }

  return messages;
}

/**
 * Extract a bare email address from a "Name <email>" or plain "email" string.
 */
function extractEmailAddress(from: string): string {
  const match = from.match(/<([^>]+)>/);
  if (match) return match[1].toLowerCase();
  return from.trim().toLowerCase();
}
