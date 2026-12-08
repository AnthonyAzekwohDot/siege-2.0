// The voice coach's natural voice: OpenAI's speech model, one short line at a time. When it cannot speak
// (no credits on the account, a refused key, no answer), the phone uses its own voice instead, so a workout
// never goes quiet.
import OpenAI from "openai";

import { DEFAULT_VOICE, VOICES, type Voice } from "@/lib/voice/voices";

export { DEFAULT_VOICE, VOICES, type Voice };

const MODEL = "gpt-4o-mini-tts";
/** How every line is delivered; the lines themselves are short and plain. */
const DELIVERY =
  "A calm, steady personal trainer standing beside him in a home gym. Plain, warm and unhurried; never shouty, never salesy. A brief pause at each full stop. British English.";

export class SpeechUnavailable extends Error {
  constructor(
    public reason: "no-credits" | "refused" | "failed",
    message: string,
  ) {
    super(message);
  }
}

let client: OpenAI | null = null;

/** One line as MP3. Throws SpeechUnavailable with the reason the phone should fall back. */
export async function synthesise(text: string, voice: Voice): Promise<ArrayBuffer> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new SpeechUnavailable("refused", "The natural voice is not connected.");
  client ??= new OpenAI({ apiKey, timeout: 15_000, maxRetries: 0 });
  try {
    const res = await client.audio.speech.create({ model: MODEL, voice, input: text, instructions: DELIVERY, response_format: "mp3" });
    return await res.arrayBuffer();
  } catch (e) {
    if (e instanceof OpenAI.APIError) {
      const text = `${e.code ?? ""} ${e.message ?? ""}`;
      if (e.status === 429 && /insufficient_quota|no credits|quota/i.test(text)) {
        throw new SpeechUnavailable("no-credits", "The natural voice is paused: the OpenAI account has no credits.");
      }
      if (e.status === 401 || e.status === 403) throw new SpeechUnavailable("refused", "The natural voice's key was refused.");
    }
    throw new SpeechUnavailable("failed", "The natural voice did not answer.");
  }
}
