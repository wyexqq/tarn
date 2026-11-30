const DB_NAME = "tarn";
const DB_VERSION = 1;

let opening: Promise<IDBDatabase> | null = null;

function database(): Promise<IDBDatabase> {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("chats")) {
          db.createObjectStore("chats", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("messages")) {
          const messages = db.createObjectStore("messages", { keyPath: "id" });
          messages.createIndex("chatId", "chatId", { unique: false });
        }
        if (!db.objectStoreNames.contains("kv")) {
          db.createObjectStore("kv");
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return opening;
}

function done(request: IDBRequest): Promise<unknown> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function getAll<T>(store: string): Promise<T[]> {
  const db = await database();
  return (await done(db.transaction(store).objectStore(store).getAll())) as T[];
}

export async function getByChat<T>(chatId: string): Promise<T[]> {
  const db = await database();
  return (await done(db.transaction("messages").objectStore("messages").index("chatId").getAll(chatId))) as T[];
}

export async function put<T>(store: string, value: T): Promise<void> {
  const db = await database();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).put(value);
  await finished(tx);
}

export async function putMany<T>(store: string, values: T[]): Promise<void> {
  if (values.length === 0) {
    return;
  }
  const db = await database();
  const tx = db.transaction(store, "readwrite");
  const objects = tx.objectStore(store);
  values.forEach((value) => objects.put(value));
  await finished(tx);
}

export async function remove(store: string, key: string): Promise<void> {
  const db = await database();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).delete(key);
  await finished(tx);
}

export async function removeChatMessages(chatId: string): Promise<void> {
  const db = await database();
  const tx = db.transaction("messages", "readwrite");
  const index = tx.objectStore("messages").index("chatId");
  const keys = (await done(index.getAllKeys(chatId))) as IDBValidKey[];
  const objects = tx.objectStore("messages");
  keys.forEach((key) => objects.delete(key));
  await finished(tx);
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const db = await database();
  return (await done(db.transaction("kv").objectStore("kv").get(key))) as T | undefined;
}

export async function kvSet<T>(key: string, value: T): Promise<void> {
  const db = await database();
  const tx = db.transaction("kv", "readwrite");
  tx.objectStore("kv").put(value, key);
  await finished(tx);
}

export async function wipeAll(): Promise<void> {
  const db = await database();
  const tx = db.transaction(["chats", "messages", "kv"], "readwrite");
  tx.objectStore("chats").clear();
  tx.objectStore("messages").clear();
  tx.objectStore("kv").clear();
  await finished(tx);
}

export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Date.now().toString(36) + Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 14);
}
