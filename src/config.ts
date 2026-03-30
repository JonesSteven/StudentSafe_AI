import "dotenv/config";

interface Config {
  OPENAI_API_KEY: string;
  AGENT_MAIL_API_KEY: string;
  STUDENT_EMAIL: string;
  PARENT_EMAIL: string;
  STUDENT_AGE: string;
  MAX_DAILY_QUESTIONS: number;
  MODEL: string;
  MODEL_DISPLAY_NAME: string;
}

const required = [
  "OPENAI_API_KEY",
  "AGENT_MAIL_API_KEY",
  "STUDENT_EMAIL",
  "PARENT_EMAIL",
  "STUDENT_AGE",
  "MAX_DAILY_QUESTIONS",
] as const;

const missing = required.filter((key) => !process.env[key]);
if (missing.length > 0) {
  console.error(
    `Missing required environment variables: ${missing.join(", ")}`
  );
  console.error("Please check your .env file.");
  process.exit(1);
}

const maxDaily = parseInt(process.env.MAX_DAILY_QUESTIONS!, 10);
if (isNaN(maxDaily) || maxDaily < 1) {
  console.error("MAX_DAILY_QUESTIONS must be a positive integer.");
  process.exit(1);
}

const studentAge = parseInt(process.env.STUDENT_AGE!, 10);
if (isNaN(studentAge) || studentAge < 1 || studentAge > 18) {
  console.error("STUDENT_AGE must be an integer between 1 and 18.");
  process.exit(1);
}

const modelEnv = (process.env.MODEL ?? "").toUpperCase();
const useProModel = modelEnv === "GPT54PRO";
const model = useProModel ? "gpt-5.4-pro" : "gpt-5.4";
const modelDisplayName = useProModel ? "GPT-5.4 Pro" : "GPT-5.4";

export const config: Config = {
  OPENAI_API_KEY: process.env.OPENAI_API_KEY!,
  AGENT_MAIL_API_KEY: process.env.AGENT_MAIL_API_KEY!,
  STUDENT_EMAIL: process.env.STUDENT_EMAIL!,
  PARENT_EMAIL: process.env.PARENT_EMAIL!,
  STUDENT_AGE: process.env.STUDENT_AGE!,
  MAX_DAILY_QUESTIONS: maxDaily,
  MODEL: model,
  MODEL_DISPLAY_NAME: modelDisplayName,
};
