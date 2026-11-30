import { For, Show, createEffect, createSignal, onCleanup } from "solid-js";

import { isBusy, send, stop } from "../engine";
import { readAttachment } from "../files";
import { haptic, startDictation, type Dictation } from "../native";
import { shortName } from "../providers";
import { activeModel, composerFiles, composerText, modelInfo, setComposerFiles, setComposerText, showToast, state } from "../store";
import { openSheet, setModelPurpose } from "../ui";
import { Icon } from "./icons";

export const [filePickRequest, setFilePickRequest] = createSignal<{ kind: "image" | "camera" | "file"; serial: number } | null>(null);

export function Composer(props: { placeholder: string }) {
  let area: HTMLTextAreaElement | undefined;
  let imageInput: HTMLInputElement | undefined;
  let cameraInput: HTMLInputElement | undefined;
  let fileInput: HTMLInputElement | undefined;
  const [dictating, setDictating] = createSignal(false);
  const [seconds, setSeconds] = createSignal(0);
  const [modelSwap, setModelSwap] = createSignal(0);
  let dictation: Dictation | null = null;
  let before = "";
  let timer = 0;
  let handledPick = 0;

  const resize = () => {
    if (!area) return;
    area.style.height = "auto";
    area.style.height = `${Math.min(160, area.scrollHeight)}px`;
  };

  createEffect(() => {
    composerText();
    queueMicrotask(resize);
  });

  createEffect(() => {
    activeModel();
    setModelSwap((value) => value + 1);
  });

  createEffect(() => {
    const request = filePickRequest();
    if (!request || request.serial === handledPick) return;
    handledPick = request.serial;
    if (!area?.isConnected || area.offsetParent === null) return;
    (request.kind === "image" ? imageInput : request.kind === "camera" ? cameraInput : fileInput)?.click();
  });

  const streaming = () => state.streamingId !== null;
  const canSend = () => (composerText().trim().length > 0 || composerFiles().length > 0) && !state.compacting;

  const submit = () => {
    if (streaming()) {
      stop();
      haptic("light");
      return;
    }
    if (!canSend() || isBusy()) return;
    const text = composerText();
    const files = composerFiles();
    setComposerText("");
    setComposerFiles([]);
    haptic("light");
    void send(text, files);
  };

  const addFiles = async (list: FileList | null) => {
    if (!list) return;
    for (const file of Array.from(list)) {
      try {
        const attachment = await readAttachment(file);
        setComposerFiles((files) => [...files, attachment]);
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error), "error");
      }
    }
  };

  const finishDictation = (keep: boolean) => {
    window.clearInterval(timer);
    const current = dictation;
    dictation = null;
    setDictating(false);
    if (!keep) setComposerText(before);
    void current?.stop();
    area?.focus();
  };

  const startVoice = async () => {
    if (dictating()) return;
    before = composerText();
    try {
      dictation = await startDictation(
        state.settings.dictation,
        (text) => setComposerText(before ? `${before.trimEnd()} ${text}` : text),
        (problem) => {
          if (problem) showToast(problem, "error");
          if (dictating()) {
            window.clearInterval(timer);
            dictation = null;
            setDictating(false);
          }
        },
      );
      haptic("medium");
      setSeconds(0);
      setDictating(true);
      timer = window.setInterval(() => setSeconds((value) => value + 1), 1000);
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), "error");
    }
  };

  onCleanup(() => {
    window.clearInterval(timer);
    void dictation?.stop();
  });

  const clock = () => `${Math.floor(seconds() / 60)}:${String(seconds() % 60).padStart(2, "0")}`;
  const label = () => {
    const ref = activeModel();
    return ref ? shortName(modelInfo(ref), ref) : "Выбрать модель";
  };

  return (
    <div class="composer">
      <Show when={composerFiles().length > 0}>
        <div class="attach-row">
          <For each={composerFiles()}>
            {(file) => (
              <span class="attach-chip">
                <span class="thumb" style={file.preview ? { "background-image": `url(${file.preview})` } : undefined}>
                  <Show when={!file.preview}>
                    <Icon name="file" />
                  </Show>
                </span>
                <span class="nm">{file.name}</span>
                <button class="ib" aria-label="Убрать" onClick={() => setComposerFiles((files) => files.filter((item) => item.id !== file.id))}>
                  <Icon name="x" />
                </button>
              </span>
            )}
          </For>
        </div>
      </Show>
      <textarea
        ref={area}
        rows={1}
        placeholder={dictating() ? "Говори…" : props.placeholder}
        value={composerText()}
        onInput={(event) => {
          setComposerText(event.currentTarget.value);
          resize();
        }}
      />
      <Show
        when={!dictating()}
        fallback={
          <div class="crow dict">
            <button class="ib" aria-label="Отмена" onClick={() => finishDictation(false)}>
              <Icon name="x" />
            </button>
            <div class="wave">
              <For each={Array.from({ length: 34 }, (_, index) => index)}>{(index) => <i style={{ "animation-delay": `${(index * 137) % 900}ms` }} />}</For>
            </div>
            <span class="rec">{clock()}</span>
            <button class="send" aria-label="Готово" onClick={() => finishDictation(true)}>
              <Icon name="check" />
            </button>
          </div>
        }
      >
        <div class="crow">
          <button class="ib" aria-label="Прикрепить" onClick={() => openSheet("attach")}>
            <Icon name="plus" />
          </button>
          <button
            class="chip"
            onClick={() => {
              setModelPurpose("chat");
              openSheet("models");
            }}
          >
            <Show when={modelSwap()} keyed>
              <span class="model-name swap">{label()}</span>
            </Show>
            <Icon name="down" />
          </button>
          <span style={{ flex: 1 }} />
          <button class="ib" aria-label="Голосовой ввод" onClick={() => void startVoice()}>
            <Icon name="mic" />
          </button>
          <button class="send" classList={{ stop: streaming() }} aria-label={streaming() ? "Остановить" : "Отправить"} disabled={!streaming() && !canSend()} onClick={submit}>
            <Show when={streaming()} keyed fallback={<Icon name="up" />}>
              <Icon name="stop" />
            </Show>
          </button>
        </div>
      </Show>
      <input ref={imageInput} type="file" accept="image/*" multiple hidden onChange={(event) => { void addFiles(event.currentTarget.files); event.currentTarget.value = ""; }} />
      <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={(event) => { void addFiles(event.currentTarget.files); event.currentTarget.value = ""; }} />
      <input ref={fileInput} type="file" multiple hidden onChange={(event) => { void addFiles(event.currentTarget.files); event.currentTarget.value = ""; }} />
    </div>
  );
}
