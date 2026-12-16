// يستقبل الملفات المشاركة من تطبيقات أخرى (واتساب مثلًا) ويمررها إلى voice.html
// لا يخزّن صفحات الموقع، لذلك تظهر التحديثات فورًا
const SHARE_CACHE = "voice2do-shared"; // الاسم نفسه في common.js

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method === "POST" && url.origin === location.origin && url.pathname.endsWith("/voice.html")) {
    e.respondWith(receive(e.request));
  }
});

async function receive(request) {
  try {
    const files = (await request.formData()).getAll("audio").filter(f => f instanceof File);
    await caches.delete(SHARE_CACHE);
    const cache = await caches.open(SHARE_CACHE);
    await Promise.all(files.map((file, i) => cache.put(`shared-${i}`, new Response(file, {
      headers: {
        "content-type": file.type || "application/octet-stream",
        "x-file-name": encodeURIComponent(file.name)
      }
    }))));
  } catch {
    // تعرض الصفحة رسالة خطأ عندما لا تجد ملفات
  }
  return Response.redirect(new URL("voice.html?shared=1", self.registration.scope), 303);
}
