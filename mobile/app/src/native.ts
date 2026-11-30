import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Clipboard } from "@capacitor/clipboard";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { Haptics, ImpactStyle, NotificationType } from "@capacitor/haptics";
import { Share } from "@capacitor/share";
import { StatusBar, Style } from "@capacitor/status-bar";
import { SpeechRecognition } from "@capacitor-community/speech-recognition";
import { SecureStorage } from "@aparajita/capacitor-secure-storage";

export const isNative = Capacitor.isNativePlatform();

export async function openExternal(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) {
    return;
  }
  if (isNative) {
    await Browser.open({ url });
  } else {
    window.open(url, "_blank", "noopener");
  }
}

export async function copyText(text: string): Promise<void> {
  if (isNative) {
    await Clipboard.write({ string: text });
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    document.body.append(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
}

export type ShareResult = "shared" | "copied" | "cancelled";

export async function shareText(title: string, text: string): Promise<ShareResult> {
  if (isNative) {
    try {
      await Share.share({ title, text, dialogTitle: title });
      return "shared";
    } catch {
      return "cancelled";
    }
  }
  if (navigator.share) {
    try {
      await navigator.share({ title, text });
      return "shared";
    } catch {
      return "cancelled";
    }
  }
  await copyText(text);
  return "copied";
}

export async function shareFile(fileName: string, content: string, base64 = false): Promise<ShareResult> {
  if (!isNative) {
    const blob = base64 ? new Blob([Uint8Array.from(atob(content), (c) => c.charCodeAt(0))]) : new Blob([content], { type: "text/markdown" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
    return "shared";
  }
  const written = await Filesystem.writeFile({
    path: fileName,
    data: content,
    directory: Directory.Cache,
    encoding: base64 ? undefined : Encoding.UTF8,
  });
  try {
    await Share.share({ title: fileName, files: [written.uri], dialogTitle: fileName });
    return "shared";
  } catch {
    return "cancelled";
  }
}

export function haptic(kind: "light" | "medium" | "success" | "warning" = "light"): void {
  if (!isNative) {
    return;
  }
  if (kind === "success" || kind === "warning") {
    void Haptics.notification({ type: kind === "success" ? NotificationType.Success : NotificationType.Warning }).catch(() => undefined);
    return;
  }
  void Haptics.impact({ style: kind === "medium" ? ImpactStyle.Medium : ImpactStyle.Light }).catch(() => undefined);
}

const SECURE_PREFIX = "tarn.";

export async function secureGet(key: string): Promise<string | null> {
  if (isNative) {
    try {
      const value = await SecureStorage.get(SECURE_PREFIX + key);
      return typeof value === "string" ? value : null;
    } catch {
      return null;
    }
  }
  return localStorage.getItem(SECURE_PREFIX + key);
}

export async function secureSet(key: string, value: string | null): Promise<void> {
  if (isNative) {
    if (value === null) {
      await SecureStorage.remove(SECURE_PREFIX + key).catch(() => undefined);
    } else {
      await SecureStorage.set(SECURE_PREFIX + key, value);
    }
    return;
  }
  if (value === null) {
    localStorage.removeItem(SECURE_PREFIX + key);
  } else {
    localStorage.setItem(SECURE_PREFIX + key, value);
  }
}

export function applyStatusBar(dark: boolean, color: string): void {
  if (!isNative) {
    return;
  }
  void StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }).catch(() => undefined);
  void StatusBar.setBackgroundColor({ color }).catch(() => undefined);
}

export function onBackButton(handler: () => boolean): void {
  if (!isNative) {
    return;
  }
  void App.addListener("backButton", () => {
    if (!handler()) {
      void App.minimizeApp();
    }
  });
}

export function onResume(handler: () => void): void {
  if (!isNative) {
    return;
  }
  void App.addListener("resume", handler);
}

export interface Dictation {
  stop: () => Promise<void>;
}

type WebRecognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

export async function startDictation(language: string, onText: (text: string) => void, onEnd: (problem: string | null) => void): Promise<Dictation> {
  if (isNative) {
    const available = await SpeechRecognition.available().catch(() => ({ available: false }));
    if (!available.available) {
      throw new Error("На телефоне нет распознавания речи. Установи приложение Google");
    }
    const permission = await SpeechRecognition.checkPermissions().catch(() => ({ speechRecognition: "denied" }));
    if (permission.speechRecognition !== "granted") {
      const asked = await SpeechRecognition.requestPermissions();
      if (asked.speechRecognition !== "granted") {
        throw new Error("Нет доступа к микрофону. Разреши его в настройках телефона");
      }
    }
    const handles: PluginListenerHandle[] = [];
    let finished = false;
    const finish = (problem: string | null) => {
      if (finished) {
        return;
      }
      finished = true;
      handles.forEach((handle) => void handle.remove());
      onEnd(problem);
    };
    handles.push(
      await SpeechRecognition.addListener("partialResults", (data: { matches?: string[] }) => {
        const best = data.matches?.[0];
        if (best !== undefined) {
          onText(best);
        }
      }),
    );
    handles.push(
      await SpeechRecognition.addListener("listeningState", (data: { status: "started" | "stopped" }) => {
        if (data.status === "stopped") {
          finish(null);
        }
      }),
    );
    SpeechRecognition.start({ language, partialResults: true, popup: false, maxResults: 1 })
      .then((result) => {
        const best = result?.matches?.[0];
        if (best) {
          onText(best);
        }
      })
      .catch((error: unknown) => finish(String(error).includes("No match") ? null : "Не удалось распознать речь"));
    return {
      stop: async () => {
        await SpeechRecognition.stop().catch(() => undefined);
        finish(null);
      },
    };
  }
  const Ctor = (window as unknown as { SpeechRecognition?: new () => WebRecognition; webkitSpeechRecognition?: new () => WebRecognition }).SpeechRecognition
    ?? (window as unknown as { webkitSpeechRecognition?: new () => WebRecognition }).webkitSpeechRecognition;
  if (!Ctor) {
    throw new Error("Голосовой ввод тут недоступен");
  }
  const recognition = new Ctor();
  recognition.lang = language;
  recognition.interimResults = true;
  recognition.continuous = true;
  let committed = "";
  recognition.onresult = (event) => {
    let interim = "";
    committed = "";
    for (let index = 0; index < event.results.length; index++) {
      const result = event.results[index];
      if (result.isFinal) {
        committed += result[0].transcript;
      } else {
        interim += result[0].transcript;
      }
    }
    onText((committed + interim).trim());
  };
  recognition.onerror = (event) => onEnd(event.error === "no-speech" ? null : "Не удалось распознать речь");
  recognition.onend = () => onEnd(null);
  recognition.start();
  return {
    stop: async () => recognition.stop(),
  };
}
