import { For, Match, Show, Switch, createEffect, onMount } from "solid-js";

import { isBusy, onChatCreated, send } from "./engine";
import { onBackButton, onResume } from "./native";
import { boot, hasAnyKey, refreshModels, registerSender, showToast, state, syncStatusBar, toasts } from "./store";
import { effectiveTheme } from "./theme";
import { back, closeDrawer, direction, drawerOpen, go, goRoot, view, type View } from "./ui";
import { ChatView } from "./components/ChatView";
import { Icon } from "./components/icons";
import { Drawer, Home, Keys, Memory, Onboarding, Settings, Spend } from "./components/Screens";
import { Sheets } from "./components/Sheets";

function Screen(props: { name: View }) {
  return (
    <section class="view" classList={{ "in-f": direction() === "f", "in-b": direction() === "b" }}>
      <Switch>
        <Match when={props.name === "onboarding"}>
          <Onboarding />
        </Match>
        <Match when={props.name === "home"}>
          <Home />
        </Match>
        <Match when={props.name === "chat"}>
          <ChatView />
        </Match>
        <Match when={props.name === "spend"}>
          <Spend />
        </Match>
        <Match when={props.name === "settings"}>
          <Settings />
        </Match>
        <Match when={props.name === "keys"}>
          <Keys />
        </Match>
        <Match when={props.name === "memory"}>
          <Memory />
        </Match>
      </Switch>
    </section>
  );
}

export function App() {
  onMount(async () => {
    registerSender((text) => {
      if (isBusy()) {
        showToast("Подожди, пока закончится ответ", "error");
        return false;
      }
      void send(text, []);
      return true;
    });
    onChatCreated(() => {
      if (view() !== "chat") go("chat");
    });
    onBackButton(back);
    onResume(() => void refreshModels());
    await boot();
    if (!hasAnyKey()) goRoot("onboarding");
    document.getElementById("boot")?.remove();
  });

  createEffect(() => {
    document.documentElement.dataset.theme = effectiveTheme();
    syncStatusBar();
  });

  createEffect(() => {
    if (state.ready && view() === "chat" && !state.currentId) goRoot("home");
  });

  return (
    <div class="app" classList={{ "drawer-open": drawerOpen() }}>
      <Show when={state.ready}>
        <Show when={view()} keyed>
          {(name) => <Screen name={name} />}
        </Show>
        <div class="scrim" classList={{ on: drawerOpen() }} onClick={closeDrawer} />
        <Drawer />
        <Sheets />
        <For each={toasts()}>
          {(toast) => (
            <div class="toast" classList={{ error: toast.error }} role="status">
              <Icon name={toast.icon} />
              <span>{toast.text}</span>
            </div>
          )}
        </For>
      </Show>
    </div>
  );
}
