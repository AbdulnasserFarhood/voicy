import { extractTasks } from "./gemini.js";

const MAX_BYTES = 14 * 1024 * 1024; // حد الطلب 20MB، وbase64 يزيد الحجم نحو الثلث
const PRIORITY = { high: "عالية", medium: "متوسطة", low: "منخفضة", none: "بدون" };
const $ = id => document.getElementById(id);

let audioBlob = null;
let audioUrl = null;
let recorder = null;
let stream = null;
let timer = null;
let busy = false;

// ---------- المفتاح ----------
try { $("key").value = sessionStorage.getItem("gemini_key") || ""; } catch {}
$("key").addEventListener("input", () => {
  try { sessionStorage.setItem("gemini_key", $("key").value.trim()); } catch {}
});

// ---------- أدوات الحالة ----------
function setStatus(text, isError = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
}

function refreshButtons() {
  const recording = recorder?.state === "recording";
  $("extract").disabled = busy || recording || !audioBlob;
  $("pick").disabled = busy || recording;
  $("record").disabled = busy;
}

function updateCount() {
  $("count").textContent = document.querySelectorAll(".task").length;
}

// ---------- الصوت ----------
function setAudio(blob) {
  if (!blob.size) return setStatus("الملف فارغ. حاول مرة أخرى.", true);
  if (blob.size > MAX_BYTES) return setStatus("الملف أكبر من 14 ميجابايت. استخدم تسجيلًا أقصر.", true);

  audioBlob = blob;
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = URL.createObjectURL(blob);
  $("player").src = audioUrl;
  $("player").hidden = false;
  setStatus("الصوت جاهز. اضغط استخرج المهام.");
  refreshButtons();
}

$("record").addEventListener("click", async () => {
  if (recorder?.state === "recording") return recorder.stop();

  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    return setStatus("التسجيل يحتاج متصفحًا حديثًا وصفحة HTTPS.", true);
  }

  $("record").disabled = true;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    recorder = new MediaRecorder(stream);

    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = () => {
      clearInterval(timer);
      stream.getTracks().forEach(t => t.stop());
      $("record").textContent = "ابدأ التسجيل";
      $("record").classList.remove("recording");
      setAudio(new Blob(chunks, { type: recorder.mimeType }));
      refreshButtons();
    };

    const started = Date.now();
    const tick = () => {
      const s = Math.floor((Date.now() - started) / 1000);
      setStatus(`جارٍ التسجيل ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);
    };
    recorder.start();
    tick();
    timer = setInterval(tick, 500);

    $("record").textContent = "أوقف التسجيل";
    $("record").classList.add("recording");
  } catch (e) {
    stream?.getTracks().forEach(t => t.stop());
    setStatus(e.name === "NotAllowedError"
      ? "لم يُسمح باستخدام الميكروفون. فعّله من إعدادات المتصفح."
      : "تعذّر تشغيل الميكروفون.", true);
  }
  refreshButtons();
});

$("pick").addEventListener("click", () => $("file").click());

$("file").addEventListener("change", e => {
  const file = e.target.files[0];
  if (file) setAudio(file);
  e.target.value = "";
});

// ---------- الاستخراج ----------
$("extract").addEventListener("click", async () => {
  const key = $("key").value.trim();
  if (!key) {
    setStatus("أدخل مفتاح Gemini API أولًا.", true);
    return $("key").focus();
  }

  busy = true;
  refreshButtons();
  setStatus("جارٍ التفريغ واستخراج المهام…");

  try {
    const { transcript, tasks } = await extractTasks(audioBlob, key, setStatus);
    $("transcript").value = transcript;
    $("tasks").replaceChildren();
    tasks.forEach(t => addTask(t));
    updateCount();
    $("results").hidden = false;
    setStatus(tasks.length
      ? "تم. اضغط على أي مهمة لمراجعتها أو تعديلها."
      : "لم أجد مهام واضحة في التسجيل.");
  } catch (e) {
    setStatus(e instanceof TypeError ? "تعذّر الاتصال. تحقق من الإنترنت." : e.message, true);
  } finally {
    busy = false;
    refreshButtons();
  }
});

// ---------- عرض المهام ----------
function make(tag, props = {}) {
  return Object.assign(document.createElement(tag), props);
}

function field(labelText, el, name, value) {
  el.dataset.field = name;
  el.value = value ?? "";
  const label = make("label");
  label.append(labelText, el);
  return label;
}

function addTask(t = {}) {
  const card = make("details", { className: "task" });
  card.setAttribute("name", "task"); // مهمة واحدة مفتوحة في كل مرة

  // الحقول
  const title = make("input", { dir: "auto" });
  const desc = make("textarea", { dir: "auto", rows: 2 });
  const priority = make("select");
  for (const [value, text] of Object.entries(PRIORITY)) priority.append(new Option(text, value));
  const due = make("input", { type: "date" });

  // السطر الظاهر دائمًا
  const name = make("span", { className: "name", dir: "auto" });
  const meta = make("span", { className: "meta" });
  const del = make("button", { type: "button", className: "delete", textContent: "×" });
  del.addEventListener("click", e => {
    e.preventDefault(); // منع فتح المهمة عند الحذف
    card.remove();
    updateCount();
  });
  const summary = make("summary");
  summary.append(name, meta, del);

  // الحقول التي تظهر عند الفتح
  const row = make("div", { className: "row" });
  row.append(
    field("الأولوية", priority, "priority", t.priority || "none"),
    field("الموعد", due, "due_date", t.due_date)
  );
  const fields = make("div", { className: "fields" });
  fields.append(
    field("المهمة", title, "title", t.title),
    field("التفاصيل", desc, "description", t.description),
    row
  );

  const refresh = () => {
    const shown = title.value.trim() || "مهمة جديدة";
    name.textContent = shown;
    del.setAttribute("aria-label", `احذف ${shown}`);

    const parts = [];
    if (priority.value !== "none") parts.push(PRIORITY[priority.value]);
    if (due.value) {
      parts.push(new Date(due.value + "T00:00").toLocaleDateString("ar-LB", {
        weekday: "short", day: "numeric", month: "numeric"
      }));
    }
    meta.textContent = parts.join(" · ");
    meta.className = `meta ${priority.value}`;
  };

  fields.addEventListener("input", refresh);
  fields.addEventListener("change", refresh);
  refresh();

  card.append(summary, fields);
  $("tasks").append(card);
  return { card, title };
}

$("add").addEventListener("click", () => {
  $("results").hidden = false;
  const { card, title } = addTask();
  updateCount();
  card.open = true;
  title.focus();
});

// ---------- النسخ ----------
function taskToLine(card) {
  const v = n => card.querySelector(`[data-field="${n}"]`).value.trim();
  const title = v("title");
  if (!title) return "";

  const extra = [];
  if (v("priority") !== "none") extra.push(`الأولوية: ${PRIORITY[v("priority")]}`);
  if (v("due_date")) extra.push(`الموعد: ${v("due_date")}`);

  const description = v("description");
  return `- ${title}` +
    (description ? `: ${description}` : "") +
    (extra.length ? ` (${extra.join("، ")})` : "");
}

$("copy").addEventListener("click", async () => {
  const lines = [...document.querySelectorAll(".task")].map(taskToLine).filter(Boolean);
  if (!lines.length) return setStatus("لا توجد مهام لنسخها.", true);

  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    $("copy").textContent = "نُسخت ✓";
    setTimeout(() => { $("copy").textContent = "انسخ المهام"; }, 2000);
  } catch {
    setStatus("تعذّر النسخ من هذا المتصفح.", true);
  }
});
