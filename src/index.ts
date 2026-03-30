import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { getState, setState, closeDb } from "./db.js";
import { initInbox, sendEmail } from "./agentmail.js";
import { startPolling, stopPolling } from "./poll.js";

async function main(): Promise<void> {
  console.log("StudentSafeAI starting up...");

  // Read system prompt
  const promptPath = path.join(process.cwd(), "systemprompt.md");
  if (!fs.existsSync(promptPath)) {
    console.error(`System prompt file not found: ${promptPath}`);
    process.exit(1);
  }
  const rawPrompt = fs.readFileSync(promptPath, "utf-8").trim();
  const systemPrompt = rawPrompt
    .replace(/\{\{STUDENT\\_AGE\}\}/g, config.STUDENT_AGE)
    .replace(/\{\{STUDENT_AGE\}\}/g, config.STUDENT_AGE);
  console.log("System prompt loaded.");

  // Initialize AgentMail inbox
  const { inboxId, email } = await initInbox();
  console.log(`Application email: ${email}`);
  console.log(`Student email: ${config.STUDENT_EMAIL}`);
  console.log(`Parent email: ${config.PARENT_EMAIL}`);

  // Send welcome emails (only on first run)
  const welcomeSent = getState("welcome_sent");
  if (!welcomeSent) {
    console.log("Sending welcome emails...");

    await sendEmail(
      inboxId,
      config.STUDENT_EMAIL,
      "Welcome to StudentSafeAI",
      `Welcome to StudentSafeAI!\n\nYou can now send your research questions to this email address. A research assistant will generate a response, which will be reviewed by your parent or guardian before it is sent to you.\n\nSimply reply to this email or send a new message to ${email} with your question.`
    );

    await sendEmail(
      inboxId,
      config.PARENT_EMAIL,
      "Welcome to StudentSafeAI",
      `Welcome to StudentSafeAI!\n\nYour student has been set up with a supervised research assistant. When they ask a question, an AI-generated research response will be sent to you for review.\n\nTo approve a response, reply to the approval email with the word "approved". The response will only be delivered to your student after your approval.\n\nYour student can submit questions by emailing: ${email}`
    );

    setState("welcome_sent", "true");
    console.log("Welcome emails sent.");
  } else {
    console.log("Welcome emails already sent (skipping).");
  }

  // Start polling
  await startPolling(inboxId, email, systemPrompt);
}

// Graceful shutdown
function shutdown(): void {
  console.log("\nShutting down StudentSafeAI...");
  stopPolling();
  closeDb();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

main().catch((err) => {
  console.error("Fatal error:", err);
  closeDb();
  process.exit(1);
});
