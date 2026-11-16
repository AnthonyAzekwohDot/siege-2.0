// The coach's natural voices (OpenAI's speech model). Shared by the speech route and Settings.
export const VOICES = ["ash", "ballad", "coral", "sage", "verse", "onyx"] as const;
export type Voice = (typeof VOICES)[number];
export const DEFAULT_VOICE: Voice = "ash";
export const isVoice = (v: unknown): v is Voice => typeof v === "string" && (VOICES as readonly string[]).includes(v);
