// حفظ التسجيلات (النص والمهام فقط) في IndexedDB على جهاز المستخدم
const DB_NAME = "voice2do";
const STORE = "recordings";
export const KEEP_LAST = 3;

let dbPromise = null;

function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { dbPromise = null; reject(req.error); };
    });
  }
  return dbPromise;
}

async function run(mode, action) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = action(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export function saveRecording(rec) {
  return run("readwrite", s => s.put(rec));
}

export function getRecording(id) {
  return run("readonly", s => s.get(id));
}

export function deleteRecording(id) {
  return run("readwrite", s => s.delete(id));
}

// أحدث التسجيلات أولًا
export async function listRecordings() {
  const all = await run("readonly", s => s.getAll());
  return (all || []).sort((a, b) => b.createdAt - a.createdAt);
}

// يحذف كل ما بعد آخر KEEP_LAST تسجيلات
export async function pruneOld() {
  const all = await listRecordings();
  for (const rec of all.slice(KEEP_LAST)) {
    await deleteRecording(rec.id);
  }
}

// طلب تخزين دائم حتى لا يمسح المتصفح البيانات تلقائيًا
export async function requestPersist() {
  try { await navigator.storage?.persist?.(); } catch {}
}
