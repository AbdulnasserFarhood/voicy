// ما تشترك فيه الصفحتان: المفتاح، وعامل الخدمة، والملفات القادمة من المشاركة
const KEY = "gemini_key";
const SHARE_CACHE = "voice2do-shared"; // الاسم نفسه في sw.js

export function bindKeyInput(input) {
  try { input.value = sessionStorage.getItem(KEY) || ""; } catch {}
  input.addEventListener("input", () => {
    try { sessionStorage.setItem(KEY, input.value.trim()); } catch {}
  });
}

export const getKey = input => input.value.trim();

export function registerSW() {
  navigator.serviceWorker?.register("sw.js").catch(() => {});
}

// يقرأ الملفات التي خزّنها sw.js مؤقتًا ثم يحذفها
export async function takeSharedFiles() {
  const cache = await caches.open(SHARE_CACHE);
  const files = [];
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    if (!res) continue;
    const name = decodeURIComponent(res.headers.get("x-file-name") || "audio");
    files.push(new File([await res.blob()], name, { type: res.headers.get("content-type") || "" }));
    await cache.delete(req);
  }
  return files;
}
