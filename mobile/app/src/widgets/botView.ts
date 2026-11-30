import type { TextRun } from "../api";
import type { MockMessage } from "./mockBot";
import type { BotButton } from "./types";

export type ButtonAction = { kind: "callback"; data: string } | { kind: "go"; button: BotButton } | { kind: "url"; url: string } | { kind: "inert" };

export interface BubbleButton {
  text: string;
  action: ButtonAction;
}

export interface BubblePicture {
  caption: string;
  source: string | null;
  isPhoto: boolean;
}

export interface Bubble {
  id: number;
  fromBot: boolean;
  runs: TextRun[];
  picture: BubblePicture | null;
  buttons: BubbleButton[][];
  date: number;
  edited: boolean;
  forwarded: boolean;
}

function isWebAddress(url: string | undefined): url is string {
  return typeof url === "string" && /^https?:\/\//i.test(url.trim());
}

function mockButton(button: BotButton): BubbleButton {
  if (isWebAddress(button.url)) {
    return { text: button.text, action: { kind: "url", url: button.url.trim() } };
  }
  if (button.go) {
    return { text: button.text, action: { kind: "go", button } };
  }
  return { text: button.text, action: { kind: "inert" } };
}

export function bubbleFromMock(message: MockMessage): Bubble {
  return {
    id: message.id,
    fromBot: message.fromBot,
    runs: message.text ? [{ text: message.text }] : [],
    picture: message.photo ? { caption: message.photo, source: null, isPhoto: true } : null,
    buttons: message.buttons.map((row) => row.map(mockButton)),
    date: message.date,
    edited: message.edited,
    forwarded: false,
  };
}

export function clockOf(date: number): string {
  return new Date(date).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}
