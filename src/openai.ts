import OpenAI from "openai";
import type { ResponseOutputItem } from "openai/resources/responses/responses.js";
import { config } from "./config.js";

const openai = new OpenAI({ apiKey: config.OPENAI_API_KEY });

const REQUEST_TIMEOUT_MS = config.MODEL === "gpt-5.4-pro"
  ? 30 * 60 * 1000  // 30 minutes for GPT-5.4 Pro
  : 20 * 60 * 1000; // 20 minutes for GPT-5.4

export async function queryLLM(
  systemPrompt: string,
  studentPrompt: string
): Promise<string> {
  console.log(`Sending query to ${config.MODEL_DISPLAY_NAME} (this may take a few minutes)...`);

  // Use streaming to keep the connection alive during long reasoning periods.
  // Models with high reasoning can take minutes before producing output,
  // which causes idle HTTP connections to be dropped. Streaming sends
  // keepalive events throughout the reasoning phase.
  const stream = openai.responses.stream(
    {
      model: config.MODEL,
      instructions: systemPrompt,
      input: studentPrompt,
      reasoning: { effort: "high" },
    },
    { timeout: REQUEST_TIMEOUT_MS }
  );

  const response = await stream.finalResponse();

  // Extract text from output items. The streaming finalResponse() may not
  // populate the convenience output_text property, so we extract directly
  // from the output array as a fallback.
  const text = response.output_text ?? extractOutputText(response.output);

  if (response.status === "incomplete") {
    const reason = response.incomplete_details?.reason ?? "unknown";
    console.warn(`OpenAI response was incomplete: ${reason}`);
    if (text) {
      return (
        text +
        "\n\n[Note: This response may be incomplete due to processing limits.]"
      );
    }
    throw new Error(`OpenAI returned incomplete response: ${reason}`);
  }

  if (!text) {
    throw new Error("OpenAI returned a response with no output text.");
  }
  return text;
}

function extractOutputText(output: ResponseOutputItem[]): string | undefined {
  const parts: string[] = [];
  for (const item of output) {
    if (item.type === "message" && item.role === "assistant") {
      for (const content of item.content) {
        if (content.type === "output_text" && content.text) {
          parts.push(content.text);
        }
      }
    }
  }
  return parts.length > 0 ? parts.join("\n") : undefined;
}
