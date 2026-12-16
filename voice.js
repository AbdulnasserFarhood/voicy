import { transcribeAudio, fileProblem } from "./gemini.js";
import { bindKeyInput, getKey, registerSW, takeSharedFiles } from "./common.js";

const $ = id => document.getElementById(id);
const EXT_MIME = {
  opus: "audio/ogg", ogg: "audio/ogg", m4a: "audio/mp4", mp4: "audio/mp4",
  mp3: "audio/mpeg", wav: "audio/wav", aac: "audio/aac", flac: "audio/flac", webm: "audio/webm"
};

const clips = []; // { id, blob, url, createdAt, ext, transcript, state, error, view }
let recorder = null;
let stream = null;
let timer = null;
let starting = false; // بانتظار إذن الميكروفون
let nextId = 1;

bindKeyInput($("key"));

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
  if (type.includes("flac")) return "flac";
  if (type.includes("aac")) return "aac";
  return "webm";
}

function formatTime(totalSeconds) {
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

// ---------- التسجيل ----------
$("record").addEventListener("click", async () => {
  if (recorder?.state === "recording") return recorder.stop();
  if (starting) return;

  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    return setStatus("التسجيل يحتاج متصفحًا حديثًا وصفحة HTTPS.", true);
  }

  starting = true;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    recorder = new MediaRecorder(stream);

    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = () => {
      clearInterval(timer);
      stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
      setRecUI(false, "اضغط للتسجيل مرة أخرى");
      const problem = fileProblem(blob);
      if (blob.size) addClip(blob); // حتى الكبير يبقى متاحًا للتحميل
      setStatus(problem || "أُضيف التسجيل إلى القائمة أدناه. حمّله إن أردت الاحتفاظ به.", Boolean(problem));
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
  } finally {
    starting = false;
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
  const problem = fileProblem(file);
  if (problem) return setStatus(problem, true);

  const ext = file.name.split(".").pop().toLowerCase();
  addClip(new Blob([file], { type: correctMime(file) }), EXT_MIME[ext] ? ext : undefined);
  setStatus(`تمت إضافة الملف: ${file.name}`);
}

// ---------- القائمة ----------
function addClip(blob, ext = extFor(blob.type)) {
  const c = {
    id: nextId++, blob, ext, url: URL.createObjectURL(blob),
    createdAt: new Date(), transcript: "", state: "idle", error: ""
  };
  c.view = clipView(c);
  clips.push(c);
  $("clips").prepend(c.view.root); // الأحدث أولًا
  updateClip(c);
}

function removeClip(id) {
  const i = clips.findIndex(c => c.id === id);
  if (i === -1) return;
  URL.revokeObjectURL(clips[i].url);
  clips[i].view.root.remove();
  clips.splice(i, 1);
  $("listPanel").hidden = clips.length === 0;
}

// ---------- التفريغ ----------
async function transcribeClip(id) {
  const c = clips.find(x => x.id === id);
  if (!c || c.state === "busy") return;

  const problem = fileProblem(c.blob);
  const key = getKey($("key"));
  if (problem || !key) {
    c.state = "error";
    c.error = problem || "أدخل مفتاح Gemini API في أعلى الصفحة أولًا.";
    updateClip(c);
    if (!problem) {
      $("keyBox").open = true;
      $("key").focus();
    }
    return;
  }

  c.state = "busy";
  c.error = "";
  updateClip(c);

  try {
    c.transcript = await transcribeAudio(c.blob, key, msg => setStatus(msg));
    c.state = "done";
    setStatus(c.transcript ? "تم استخراج النص." : "لم يُسمع كلام واضح في التسجيل.");
  } catch (e) {
    c.state = "error";
    c.error = e.message;
    setStatus("");
  }
  updateClip(c);
}

// ---------- العرض ----------
function make(tag, props = {}) {
  return Object.assign(document.createElement(tag), props);
}

// يُبنى عنصر كل تسجيل مرة واحدة، حتى لا يتوقف الصوت أو يضيع التركيز عند تحديث تسجيل آخر
function clipView(c) {
  const root = make("li", { className: "clip" });
  const head = make("div", { className: "clip-head" });
  const time = make("strong", {
    textContent: c.createdAt.toLocaleTimeString("ar-LB", { hour: "2-digit", minute: "2-digit" })
  });

  const extract = make("button", { type: "button", className: "clip-ex" });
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
  const result = make("div");
  root.append(head, audio, result);
  return { root, extract, result };
}

function updateClip(c) {
  const { extract, result } = c.view;
  $("listPanel").hidden = clips.length === 0;

  extract.disabled = c.state === "busy";
  extract.textContent = c.state === "busy"
    ? "جارٍ الاستخراج…"
    : (c.transcript ? "أعد الاستخراج" : "استخرج النص");

  const parts = [];
  if (c.state === "busy") parts.push(make("div", { className: "loader" }));
  if (c.state === "error") parts.push(make("p", { className: "clip-err", textContent: c.error }));
  if (c.transcript) {
    const area = make("textarea", {
      className: "clip-text", dir: "auto", rows: 4, value: c.transcript, readOnly: c.state === "busy"
    });
    area.setAttribute("aria-label", "النص المستخرج");
    area.addEventListener("input", () => { c.transcript = area.value; });
    parts.push(area);
  }
  result.replaceChildren(...parts);
}

// ---------- رفع ملف صوتي ----------
$("pick").addEventListener("click", () => $("file").click());

$("file").addEventListener("change", e => {
  const file = e.target.files[0];
  e.target.value = "";
  if (file) addUploadedClip(file);
});

$("shareHelp").addEventListener("click", () => {
  const show = $("shareTip").hidden;
  $("shareTip").hidden = !show;
  $("shareHelp").setAttribute("aria-expanded", String(show));
});

// التسجيلات في الذاكرة فقط، فننبّه قبل مغادرة الصفحة
window.addEventListener("beforeunload", e => {
  if (clips.length || recorder?.state === "recording") e.preventDefault();
});

// ---------- استقبال الملفات من خارج الصفحة ----------
// "فتح باستخدام" على الكمبيوتر بعد تثبيت الموقع
if ("launchQueue" in window) {
  launchQueue.setConsumer(async launchParams => {
    for (const handle of launchParams.files || []) {
      addUploadedClip(await handle.getFile());
    }
  });
}

// قائمة المشاركة على أندرويد: يستقبلها sw.js ثم يفتح voice.html?shared=1
async function receiveShared() {
  const shared = new URLSearchParams(location.search).get("shared");
  if (!shared) return;
  history.replaceState(null, "", location.pathname);
  try {
    const files = await takeSharedFiles();
    if (!files.length) throw new Error("empty");
    files.forEach(addUploadedClip);
  } catch {
    setStatus("لم يصل ملف صوتي من المشاركة. جرّب مرة أخرى أو ارفعه من هنا.", true);
  }
}

registerSW();
receiveShared();
