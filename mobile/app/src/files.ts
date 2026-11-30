import { newId } from "./db";
import type { Attachment } from "./store";

const MAX_IMAGE_SIDE = 1600;
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const MAX_TEXT_CHARS = 300_000;
const TEXT_EXTENSIONS = /\.(txt|md|markdown|csv|tsv|json|xml|yaml|yml|toml|ini|log|html|htm|css|js|jsx|ts|tsx|py|rs|go|java|kt|swift|c|h|cpp|hpp|cs|php|rb|sh|sql|env|conf)$/i;

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function shrinkImage(file: File): Promise<{ data: string; mime: string; preview: string }> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Не получилось открыть картинку");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.86);
    const previewCanvas = document.createElement("canvas");
    const previewScale = Math.min(1, 240 / Math.max(canvas.width, canvas.height));
    previewCanvas.width = Math.max(1, Math.round(canvas.width * previewScale));
    previewCanvas.height = Math.max(1, Math.round(canvas.height * previewScale));
    previewCanvas.getContext("2d")?.drawImage(canvas, 0, 0, previewCanvas.width, previewCanvas.height);
    return { data: dataUrl.split(",")[1] ?? "", mime: "image/jpeg", preview: previewCanvas.toDataURL("image/jpeg", 0.7) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function readAttachment(file: File): Promise<Attachment> {
  const name = file.name || "файл";
  if (file.type.startsWith("image/") && file.type !== "image/svg+xml") {
    const { data, mime, preview } = await shrinkImage(file);
    return { id: newId(), kind: "image", name, mime, data, size: data.length, tokens: 1600, preview };
  }
  if (file.type === "application/pdf" || /\.pdf$/i.test(name)) {
    if (file.size > MAX_PDF_BYTES) throw new Error("PDF больше 20 МБ");
    const data = (await readAsDataUrl(file)).split(",")[1] ?? "";
    return { id: newId(), kind: "pdf", name, mime: "application/pdf", data, size: file.size, tokens: Math.max(1500, Math.round(file.size / 40)) };
  }
  if (file.type.startsWith("text/") || TEXT_EXTENSIONS.test(name) || file.type === "application/json") {
    const text = await file.text();
    if (text.length > MAX_TEXT_CHARS) throw new Error("Файл слишком большой");
    return { id: newId(), kind: "text", name, mime: file.type || "text/plain", data: text, size: text.length, tokens: Math.ceil(text.length / 3) };
  }
  throw new Error("Такой файл модель не прочитает. Подойдут фото, PDF и текстовые файлы");
}
