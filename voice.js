import { transcribeAudio } from "./gemini.js";

const $ = id => document.getElementById(id);
const EXT_MIME = {
  opus: "audio/ogg", ogg: "audio/ogg", m4a: "audio/mp4", mp4: "audio/mp4",
  mp3: "audio/mpeg", wav: "audio/wav", aac: "audio/aac", flac: "audio/flac", webm: "audio/webm"
};

const clips = []; // { id, blob, url, createdAt, ext, transcript, state, error }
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
  if (type.includes("mp4") || type.includes("m4a")) return "m4a";
  if (type.includes("mpeg") || type.includes("mp3")) return "mp3";
  if (type.includes("wav")) return "wav";
  return "webm";
}

function formatTime(totalSeconds) {
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

// ---------- التسجيل ----------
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

// يحدد النوع الصحيح من الامتداد أولًا، لأن المتصفح قد يعطي نوعًا غير مدعوم
function correctMime(file) {
  const ext = (file.name || "").split(".").pop().toLowerCase();
  if (EXT_MIME[ext]) return EXT_MIME[ext];
  if (file.type.startsWith("audio/")) return file.type;
  return "audio/ogg";
}

function addUploadedClip(file) {
  const MAX = 14 * 1024 * 1024;
  if (!file.size) return setStatus("الملف فارغ.", true);
  if (file.size > MAX) return setStatus("الملف أكبر من 14 ميجابايت.", true);

  const blob = new Blob([file], { type: correctMime(file) });
  addClip(blob);
  setStatus(`تمت إضافة الملف: ${file.name}`);
}

function removeClip(id) {
  const i = clips.findIndex(c => c.id === id);
  if (i === -1) return;
  URL.revokeObjectURL(clips[i].url);
  clips.splice(i, 1);
  renderClips();
}

// ---------- التفريغ ----------
async function transcribeClip(id) {
  const c = clips.find(x => x.id === id);
  if (!c || c.state === "busy") return;

  const key = (sessionStorage.getItem("gemini_key") || "").trim();
  if (!key) {
    c.state = "error";
    c.error = "أدخل مفتاح Gemini في الصفحة الرئيسية أولًا، ثم ارجع إلى هنا.";
    return renderClips();
  }

  c.state = "busy";
  c.error = "";
  renderClips();

  try {
    c.transcript = await transcribeAudio(c.blob, key, msg => setStatus(msg));
    c.state = "done";
    setStatus(c.transcript ? "تم استخراج النص." : "لم يُسمع كلام واضح في التسجيل.");
  } catch (e) {
    c.state = "error";
    c.error = e instanceof TypeError ? "تعذّر الاتصال. تحقق من الإنترنت." : e.message;
  }
  renderClips();
}

// ---------- العرض ----------
function make(tag, props = {}) {
  return Object.assign(document.createElement(tag), props);
}

function clipElement(c) {
  const li = make("li", { className: "clip" });

  const head = make("div", { className: "clip-head" });
  const time = make("strong", {
    textContent: c.createdAt.toLocaleTimeString("ar-LB", { hour: "2-digit", minute: "2-digit" })
  });

  const extract = make("button", {
    type: "button",
    className: "clip-ex",
    disabled: c.state === "busy",
    textContent: c.state === "busy" ? "جارٍ الاستخراج…" : (c.transcript ? "أعد الاستخراج" : "استخرج النص")
  });
  extract.addEventListener("click", () => transcribeClip(c.id));

  const dl = make("a", {
    className: "link",
    href: c.url,
    download: `voice-${c.createdAt.getTime()}.${c.ext}`,
    textContent: "تحميل"
  });

  const del = make("button", { type: "button", className: "clip-del", textContent: "حذف" });
  del.addEventListener("click", () => removeClip(c.id));

  head.append(time, extract, dl, del);

  const audio = make("audio", { controls: true, preload: "metadata", src: c.url });
  li.append(head, audio);

  if (c.state === "busy") {
    li.append(make("div", { className: "loader" }));
  } else if (c.state === "error") {
    li.append(make("p", { className: "clip-err", textContent: c.error }));
  } else if (c.state === "done") {
    const area = make("textarea", { className: "clip-text", dir: "auto", rows: 4, value: c.transcript });
    area.setAttribute("aria-label", "النص المستخرج");
    area.addEventListener("input", () => { c.transcript = area.value; });
    li.append(area);
  }

  return li;
}

function renderClips() {
  $("listPanel").hidden = clips.length === 0;
  $("clips").replaceChildren(...clips.map(clipElement));
}
// ---------- رفع ملف صوتي ----------
$("pick").addEventListener("click", () => $("file").click());

$("file").addEventListener("change", e => {
  const file = e.target.files[0];
  e.target.value = "";
  if (file) addUploadedClip(file);
});

$("shareHelp").addEventListener("click", () => {
$("shareTip").hidden = !$("shareTip").hidden;
});

function addUploadedClip(file) {
  const MAX = 14 * 1024 * 1024;
  if (!file.size) return setStatus("الملف فارغ.", true);
  if (file.size > MAX) return setStatus("الملف أكبر من 14 ميجابايت.", true);

  const blob = file.slice(0, file.size, file.type || "audio/ogg");
  addClip(blob);
  setStatus(`تمت إضافة الملف: ${file.name}`);
}

// ---------- استقبال الملف من قائمة المشاركة ----------
// يعمل عندما يُثبَّت الموقع كتطبيق ويُختار من قائمة المشاركة
const params = new URLSearchParams(location.search);
if ("launchQueue" in window) {
  launchQueue.setConsumer(async launchParams => {
    for (const handle of launchParams.files || []) {
      const file = await handle.getFile();
      addUploadedClip(file);
    }
  });
}
