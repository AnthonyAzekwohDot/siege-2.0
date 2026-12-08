// The voice coach's audio, alone, so it can be swapped. One <audio> element is unlocked inside the tap that
// starts a session (iPhones play sound only after a tap) and reused for every line. A line ends on `ended`,
// `error`, or a timeout, never on `ended` alone, so a stalled clip cannot stop the session; a stalled clip is
// stopped and the line said in the phone's own voice (speechSynthesis) instead.
//
// On an iPhone the coach plays over his music: the page's audio session is "ambient", which WebKit maps to
// AVAudioSessionCategoryAmbient. That mixes with other apps and is muted by the ringer switch. No web audio
// session type lowers other apps' audio; "playback" would play through silent mode but stop his music.

const SILENCE =
  "data:audio/mpeg;base64,SUQzBAAAAAAAIlRTU0UAAAAOAAADTGF2ZjYyLjMuMTAwAAAAAAAAAAAAAAD/84TAAAAAAAAAAAAASW5mbwAAAA8AAAAJAAAEIABFRUVFRUVFRUVFRV1dXV1dXV1dXV1ddHR0dHR0dHR0dHSLi4uLi4uLi4uLi6KioqKioqKioqKiurq6urq6urq6urrR0dHR0dHR0dHR0ejo6Ojo6Ojo6Ojo//////////////8AAAAATGF2YzYyLjExAAAAAAAAAAAAAAAAJAPwAAAAAAAABCAN5nzjAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/80TEAAAAA0gAAAAATEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy7/80TEUwAAA0gAAAAAMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy7/80TEpgAAA0gAAAAAMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy7/80TErAAAA0gAAAAAMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy7/80TErAAAA0gAAAAAMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy7/80TErAAAA0gAAAAAMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy7/80TErAAAA0gAAAAAMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80TErAAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80TErAAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU=";

export type PlayOutcome = "ended" | "error" | "timeout" | "device-voice";

export class VoicePlayer {
  private audio: HTMLAudioElement | null = null;
  private current: (() => void) | null = null;
  unlocked = false;

  /** Call inside the tap. Starts a silent clip on the shared element and wakes the phone's own voice. */
  unlock(): Promise<boolean> {
    const a = this.audio ?? new Audio();
    a.preload = "auto";
    a.setAttribute("playsinline", "");
    this.audio = a;
    a.src = SILENCE;
    let started: Promise<void>;
    try {
      started = a.play();
    } catch {
      started = Promise.reject(new Error("play threw"));
    }
    try {
      if ("speechSynthesis" in window) {
        const u = new SpeechSynthesisUtterance(" ");
        u.volume = 0;
        window.speechSynthesis.speak(u);
      }
    } catch {
      /* the phone's voice is only the fallback */
    }
    return started.then(
      () => (this.unlocked = true),
      () => (this.unlocked = false),
    );
  }

  /** Plays one MP3 line on the unlocked element. */
  playClip(clip: Blob, budgetMs: number): Promise<PlayOutcome> {
    const a = this.audio;
    if (!a) return Promise.resolve("error");
    const url = URL.createObjectURL(clip);
    return new Promise<PlayOutcome>((resolve) => {
      let settled = false;
      const finish = (o: PlayOutcome) => {
        if (settled) return;
        settled = true;
        a.removeEventListener("ended", onEnded);
        a.removeEventListener("error", onError);
        clearTimeout(timer);
        this.current = null;
        URL.revokeObjectURL(url);
        resolve(o);
      };
      const onEnded = () => finish("ended");
      const onError = () => finish("error");
      // A stalled clip is stopped, so it cannot sound on after the session has moved on.
      const timer = setTimeout(() => {
        a.pause();
        a.removeAttribute("src");
        finish("timeout");
      }, budgetMs + 4000);
      this.current = () => {
        a.pause();
        finish("ended");
      };
      a.addEventListener("ended", onEnded);
      a.addEventListener("error", onError);
      a.src = url;
      a.play().catch(() => finish("error"));
    });
  }

  /** The phone's own voice: British English where the phone has one. */
  speakDevice(text: string, budgetMs: number): Promise<PlayOutcome> {
    if (!("speechSynthesis" in window)) return Promise.resolve("error");
    return new Promise<PlayOutcome>((resolve) => {
      let settled = false;
      const finish = (o: PlayOutcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.current = null;
        resolve(o);
      };
      const timer = setTimeout(() => {
        try {
          window.speechSynthesis.cancel();
        } catch {
          /* nothing to stop */
        }
        finish("timeout");
      }, budgetMs + 4000);
      try {
        const u = new SpeechSynthesisUtterance(text);
        const voices = window.speechSynthesis.getVoices();
        const gb = voices.find((v) => v.lang === "en-GB") ?? voices.find((v) => v.lang?.startsWith("en"));
        if (gb) u.voice = gb;
        u.lang = gb?.lang ?? "en-GB";
        u.onend = () => finish("device-voice");
        u.onerror = () => finish("error");
        this.current = () => {
          window.speechSynthesis.cancel();
          finish("device-voice");
        };
        window.speechSynthesis.speak(u);
      } catch {
        finish("error");
      }
    });
  }

  /** Stops whatever is speaking; its play call resolves at once. */
  stop() {
    this.current?.();
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* nothing to stop */
    }
  }
}
