import { createSignal } from "solid-js";

export type View = "onboarding" | "home" | "chat" | "spend" | "settings" | "keys" | "memory";
export type SheetName = "models" | "attach" | "msgact" | "chatmenu" | "rename" | "keyedit" | "limit" | "memoryedit" | "language";

const [view, setView] = createSignal<View>("home");
const [direction, setDirection] = createSignal<"f" | "b" | "none">("none");
const [stack, setStack] = createSignal<View[]>([]);
const [drawerOpen, setDrawerOpen] = createSignal(false);
const [sheet, setSheet] = createSignal<SheetName | null>(null);
const [menuChatId, setMenuChatId] = createSignal<string | null>(null);
const [actionMessageId, setActionMessageId] = createSignal<string | null>(null);
const [keyProvider, setKeyProvider] = createSignal<string>("anthropic");
const [modelPurpose, setModelPurpose] = createSignal<"chat" | "default" | "regenerate">("chat");
const [memoryEditId, setMemoryEditId] = createSignal<string | null>(null);
const [freshChatId, setFreshChatId] = createSignal<string | null>(null);

export { actionMessageId, direction, drawerOpen, freshChatId, keyProvider, memoryEditId, menuChatId, modelPurpose, sheet, view };
export { setActionMessageId, setFreshChatId, setKeyProvider, setMemoryEditId, setMenuChatId, setModelPurpose };

export function go(next: View): void {
  closeAll();
  if (next === view()) return;
  setStack((list) => [...list, view()]);
  setDirection("f");
  setView(next);
}

export function goRoot(next: View): void {
  closeAll();
  setStack([]);
  setDirection(next === view() ? "none" : "b");
  setView(next);
}

export function back(): boolean {
  if (sheet()) {
    setSheet(null);
    return true;
  }
  if (drawerOpen()) {
    setDrawerOpen(false);
    return true;
  }
  const list = stack();
  if (list.length === 0) {
    if (view() !== "home" && view() !== "onboarding") {
      setDirection("b");
      setView("home");
      return true;
    }
    return false;
  }
  setStack(list.slice(0, -1));
  setDirection("b");
  setView(list[list.length - 1]);
  return true;
}

export function openSheet(name: SheetName): void {
  setSheet(name);
}

export function closeSheet(): void {
  setSheet(null);
}

export function openDrawer(): void {
  setSheet(null);
  setDrawerOpen(true);
}

export function closeDrawer(): void {
  setDrawerOpen(false);
}

export function closeAll(): void {
  setSheet(null);
  setDrawerOpen(false);
}
