import { config } from "./config.js";
import {
  isMessageProcessed,
  markMessageProcessed,
  createPendingApproval,
  getPendingApprovalByThreadId,
  markApproved,
  getDeploymentTimestamp,
  countQuestionsInWindow,
  getOldestQuestionInWindow,
  recordStudentQuestion,
} from "./db.js";
import {
  sendEmail,
  listMessages,
  type IncomingMessage,
} from "./agentmail.js";
import { queryLLM } from "./openai.js";

const POLL_INTERVAL_MS = 15_000;

let running = true;

export function stopPolling(): void {
  running = false;
}

export async function startPolling(
  inboxId: string,
  inboxEmail: string,
  systemPrompt: string
): Promise<void> {
  console.log(
    `Polling for messages every ${POLL_INTERVAL_MS / 1000} seconds...`
  );

  while (running) {
    try {
      await pollOnce(inboxId, inboxEmail, systemPrompt);
    } catch (err) {
      console.error("Error during poll cycle:", err);
    }

    if (running) {
      await sleep(POLL_INTERVAL_MS);
    }
  }
}

async function pollOnce(
  inboxId: string,
  inboxEmail: string,
  systemPrompt: string
): Promise<void> {
  const deploymentTs = getDeploymentTimestamp();
  const after = deploymentTs ? new Date(deploymentTs) : undefined;
  const messages = await listMessages(inboxId, after);

  for (const msg of messages) {
    if (isMessageProcessed(msg.messageId)) {
      continue;
    }

    // Mark the message as processed immediately to prevent reprocessing
    // on restart. The OpenAI query can take minutes, and if the app crashes
    // mid-query without this, the message would be sent to OpenAI again.
    markMessageProcessed(msg.messageId);

    try {
      await handleMessage(inboxId, inboxEmail, systemPrompt, msg);
    } catch (err) {
      console.error(
        `Error handling message ${msg.messageId} from ${msg.from}:`,
        err
      );
    }
  }
}

async function handleMessage(
  inboxId: string,
  inboxEmail: string,
  systemPrompt: string,
  msg: IncomingMessage
): Promise<void> {
  const senderEmail = msg.from.toLowerCase();
  const studentEmail = config.STUDENT_EMAIL.toLowerCase();
  const parentEmail = config.PARENT_EMAIL.toLowerCase();
  const selfEmail = inboxEmail.toLowerCase();

  // Skip messages sent by the application itself (outgoing mail appears in inbox)
  if (senderEmail === selfEmail) {
    return;
  }

  if (senderEmail === studentEmail) {
    await handleStudentMessage(inboxId, systemPrompt, msg);
  } else if (senderEmail === parentEmail) {
    await handleParentMessage(inboxId, msg);
  } else {
    console.log(`Ignoring message from unknown sender: ${senderEmail}`);
  }
}

async function handleStudentMessage(
  inboxId: string,
  systemPrompt: string,
  msg: IncomingMessage
): Promise<void> {
  console.log(`Received question from student: "${msg.subject}"`);

  const studentQuestion = msg.body.trim();
  if (!studentQuestion) {
    console.log("Student message had empty body, skipping.");
    return;
  }

  // Check daily question limit
  const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
  const questionsAsked = countQuestionsInWindow(TWENTY_FOUR_HOURS_MS);
  if (questionsAsked >= config.MAX_DAILY_QUESTIONS) {
    const oldestTs = getOldestQuestionInWindow(TWENTY_FOUR_HOURS_MS);
    const retryAt = oldestTs
      ? new Date(new Date(oldestTs).getTime() + TWENTY_FOUR_HOURS_MS)
      : new Date(Date.now() + TWENTY_FOUR_HOURS_MS);
    const retryTimeStr = retryAt.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
    console.log(
      `Daily question limit reached (${config.MAX_DAILY_QUESTIONS}). Next slot at ${retryTimeStr}.`
    );
    await sendEmail(
      inboxId,
      config.STUDENT_EMAIL,
      "StudentSafeAI: Daily Question Limit Reached",
      `The maximum number of questions has been asked today. Please try again at ${retryTimeStr}.`
    );
    return;
  }

  // Record this question for rate limiting
  recordStudentQuestion();

  // Query the LLM
  const researchResponse = await queryLLM(systemPrompt, studentQuestion);
  console.log("Received research response from LLM.");

  // Send to parent for approval
  const truncatedSubject =
    msg.subject.length > 60 ? msg.subject.substring(0, 60) + "..." : msg.subject;

  const parentSubject = `StudentSafeAI: Approval Required - ${truncatedSubject}`;
  const parentTextBody = `Please review the research response below. Reply to this email with the word "approved" to send it to the student.\n\nQuestion:\n${studentQuestion}\n\nResponse:\n${stripMarkdown(researchResponse)}`;
  const parentHtmlBody = formatQuestionResponseHtml(
    studentQuestion,
    researchResponse,
    `Please review the research response below. Reply to this email with the word "approved" to send it to the student.`
  );

  const parentMsg = await sendEmail(
    inboxId,
    config.PARENT_EMAIL,
    parentSubject,
    parentTextBody,
    parentHtmlBody
  );

  console.log(`Sent research response to parent for approval.`);

  // Store pending approval
  createPendingApproval(
    msg.messageId,
    msg.subject,
    studentQuestion,
    researchResponse,
    parentMsg.messageId,
    parentMsg.threadId
  );
}

async function handleParentMessage(
  inboxId: string,
  msg: IncomingMessage
): Promise<void> {
  // Extract only the parent's own reply text, ignoring quoted content from
  // the original approval request. Email clients typically prefix quoted
  // text with ">" or start it after a line like "On ... wrote:".
  const fullBody = msg.body.trim();
  const replyText = extractReplyText(fullBody).toLowerCase();

  if (!/\bapproved\b/.test(replyText)) {
    console.log(
      `Parent message does not contain "approved", ignoring: "${msg.subject}"`
    );
    return;
  }

  // Match the approval to the correct pending question by email thread.
  // The parent replies to the approval request, so the threadId links back
  // to the original outgoing message.
  if (!msg.threadId) {
    console.log("Parent approval has no thread ID, cannot match to a pending question.");
    return;
  }

  const pending = getPendingApprovalByThreadId(msg.threadId);

  if (!pending) {
    console.log(`Parent sent approval but no pending approval found for thread ${msg.threadId}.`);
    return;
  }

  console.log(
    `Parent approved response for student question: "${pending.student_email_subject}"`
  );

  // Send the research response to the student
  const studentSubject = `StudentSafeAI: ${pending.student_email_subject ?? "Your Research Response"}`;
  const question = pending.student_question ?? "";
  const studentTextBody = `Question:\n${question}\n\nResponse:\n${stripMarkdown(pending.research_response)}`;
  const studentHtmlBody = formatQuestionResponseHtml(question, pending.research_response);

  await sendEmail(
    inboxId,
    config.STUDENT_EMAIL,
    studentSubject,
    studentTextBody,
    studentHtmlBody
  );

  markApproved(pending.id);
  console.log("Research response sent to student.");
}

/**
 * Extract only the reply portion of an email, stripping quoted content.
 * Email clients quote previous messages with ">" prefixes or after a
 * line like "On ... wrote:". We return only the text the parent typed.
 */
function extractReplyText(body: string): string {
  const lines = body.split("\n");
  const replyLines: string[] = [];

  for (const line of lines) {
    // Stop at quoted text markers
    if (/^>/.test(line.trim())) break;
    if (/^On .+ wrote:$/i.test(line.trim())) break;

    replyLines.push(line);
  }

  return replyLines.join("\n").trim();
}

/**
 * Strip markdown formatting from text for use in plain-text emails.
 * Converts [text](url) to "text (url)" and removes ** bold markers.
 */
function stripMarkdown(s: string): string {
  return (s ?? "")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
    .replace(/\*\*(.+?)\*\*/g, "$1");
}

/**
 * Convert a plain-text response containing markdown into HTML email content.
 * - Markdown links [text](url) become clickable <a> tags
 * - Markdown bold **text** becomes <b> tags
 * - Formats the question + response with labels
 */
function formatQuestionResponseHtml(
  question: string,
  response: string,
  preamble?: string
): string {
  const escapeHtml = (s: string): string =>
    (s ?? "").replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");

  const markdownToHtml = (s: string): string =>
    escapeHtml(s)
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');

  const responseHtml = markdownToHtml(response)
    .replace(/\n/g, "<br>");
  const questionHtml = escapeHtml(question).replace(/\n/g, "<br>");

  let html = "";
  if (preamble) {
    html += `<p>${escapeHtml(preamble)}</p><hr>`;
  }
  html += `<p><b>Question:</b><br>${questionHtml}</p>`;
  html += `<p><b>Response:</b><br>${responseHtml}</p>`;
  return html;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
