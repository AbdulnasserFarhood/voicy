// يستقبل الملفات المشاركة من واتساب عبر POST إلى /share-target
// ويخزّنها في Cache API ثم يحوّل المستخدم إلى voice.html
const SHARE_CACHE = "voice2do-shared";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method === "POST" && url.origin === self.location.origin && url.pathname.endsWith("/share-target")) {
    e.respondWith(receive(e.request));
  }
});

async function receive(request) {
  try {
    const form = await request.formData();
    const files = form.getAll("audio").filter(f => f instanceof File);

    const cache = await caches.open(SHARE_CACHE);
    await cache.keys().then(keys => Promise.all(keys.map(k => cache.delete(k))));

    await Promise.all(files.map((file, i) => cache.put(`/shared/${i}`, new Response(file, {
      headers: {
        "content-type": file.type || "application/octet-stream",
        "x-file-name": encodeURIComponent(file.name)
      }
    }))));
  } catch (err) {
    // إذا فشل الاستقبال تفتح الصفحة بدون ملفات، وتعرض رسالة مناسبة
  }
  return Response.redirect(new URL("voice.html?shared=1", self.registration.scope), 303);
}
