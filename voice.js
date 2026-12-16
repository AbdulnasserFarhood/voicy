const $ = id => document.getElementById(id);

const clips = []; // كل عنصر: { id, url, createdAt, ext }
let recorder = null;
let stream = null;
let timer = null;

function setStatus(text, isError = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
}

function setRecUI(on, label) {
  const btn = $("record");
  btn.classList.toggle("recording", on);
  btn.setAttribute("aria-label", on ? "أوقف التسجيل" : "ابدأ التسجيل");
  $("recLabel").textContent = label;
}

function extFor(type) {
  if (type.includes("ogg")) return "ogg";
  if (type.includes("mp4")) return "m4a";
  return "webm";
}

function formatTime(totalSeconds) {
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

$("record").addEventListener("click", async () => {
  if (recorder?.state === "recording") return recorder.stop();

  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    return setStatus("التسجيل يحتاج متصفحًا حديثًا وصفحة HTTPS.", true);
  }

  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    recorder = new MediaRecorder(stream);

    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = () => {
      clearInterval(timer);
      stream.getTracks().forEach(t => t.stop());
      const type = recorder.mimeType || "audio/webm";
      addClip(new Blob(chunks, { type }));
      setRecUI(false, "اضغط للتسجيل مرة أخرى");
      setStatus("تم حفظ التسجيل في القائمة أدناه.");
    };

    const started = Date.now();
    const tick = () => {
      const s = Math.floor((Date.now() - started) / 1000);
      setRecUI(true, `جارٍ التسجيل ${formatTime(s)}`);
    };
    recorder.start();
    tick();
    timer = setInterval(tick, 500);
    setStatus("");
  } catch (e) {
    stream?.getTracks().forEach(t => t.stop());
    setStatus(e.name === "NotAllowedError"
      ? "لم يُسمح باستخدام الميكروفون. فعّله من إعدادات المتصفح."
      : "تعذّر تشغيل الميكروفون.", true);
  }
});

function addClip(blob) {
  clips.unshift({
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    url: URL.createObjectURL(blob),
    createdAt: new Date(),
    ext: extFor(blob.type)
  });
  renderClips();
}

function removeClip(id) {
  const i = clips.findIndex(c => c.id === id);
  if (i === -1) return;
  URL.revokeObjectURL(clips[i].url);
  clips.splice(i, 1);
  renderClips();
}

function renderClips() {
  $("listPanel").hidden = clips.length === 0;

  $("clips").replaceChildren(...clips.map(c => {
    const li = document.createElement("li");
    li.className = "clip";

    const head = document.createElement("div");
    head.className = "clip-head";

    const time = document.createElement("strong");
    time.textContent = c.createdAt.toLocaleTimeString("ar-LB", { hour: "2-digit", minute: "2-digit" });

    const dl = document.createElement("a");
    dl.className = "link";
    dl.href = c.url;
    dl.download = `voice-${c.createdAt.getTime()}.${c.ext}`;
    dl.textContent = "تحميل";

    const del = document.createElement("button");
    del.type = "button";
    del.className = "clip-del";
    del.textContent = "حذف";
    del.addEventListener("click", () => removeClip(c.id));

    head.append(time, dl, del);

    const audio = document.createElement("audio");
    audio.controls = true;
    audio.preload = "metadata";
    audio.src = c.url;

    li.append(head, audio);
    return li;
  }));
}
