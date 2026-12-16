import { extractTasks, fileProblem } from "./gemini.js";
import { bindKeyInput, getKey, registerSW } from "./common.js";
import {
  saveRecording, getRecording, listRecordings, pruneOld, requestPersist, deleteRecording
} from "./storage.js";

const PRIORITY = { high: "عالية", medium: "متوسطة", low: "منخفضة", none: "بدون" };
const STATUS = { new: "جديدة", doing: "جارية", done: "مكتملة" };
const $ = id => document.getElementById(id);

let audioBlob = null;
let audioUrl = null;
let recorder = null;
let stream = null;
let timer = null;
let busy = false;
let starting = false;   // بانتظار إذن الميكروفون

let current = null;     // التسجيل المفتوح حاليًا
let saveTimer = null;   // مؤقت الحفظ التلقائي
let shownIds = new Set();

const newId = () => (crypto.randomUUID
  ? crypto.randomUUID()
  : String(Date.now()) + Math.random().toString(16).slice(2));
const newRecord = () => ({ id: newId(), createdAt: Date.now(), transcript: "", tasks: [] });

// ---------- المفتاح ----------
bindKeyInput($("key"));

// ---------- الحالة والأزرار ----------
function setStatus(text, isError = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
}

function refreshButtons() {
  const recording = recorder?.state === "recording";
  $("record").disabled = busy || starting;
  $("pick").disabled = busy || recording || starting;
  $("extract").disabled = busy || recording || starting || !audioBlob;
  $("loader").hidden = !busy;
}

function setRecordingUI(on, label) {
  const btn = $("record");
  btn.classList.toggle("recording", on);
  btn.setAttribute("aria-label", on ? "أوقف التسجيل" : "ابدأ التسجيل");
  $("recLabel").textContent = label;
}

function updateCount() {
  const badge = $("count");
badge.classList.remove("bump");
void badge.offsetWidth; // إعادة تشغيل الأنيميشن
badge.classList.add("bump");
  $("count").textContent = document.querySelectorAll(".task").length;
  applyFilter();
}

// ---------- التبويبات ----------
const tabs = [...document.querySelectorAll(".tab")];

function showTab(name) {
  for (const tab of tabs) {
    const on = tab.dataset.tab === name;
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
    $(`panel-${tab.dataset.tab}`).hidden = !on;
  }
}

tabs.forEach(tab => tab.addEventListener("click", () => showTab(tab.dataset.tab)));

document.querySelector(".tabs").addEventListener("keydown", e => {
  if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
  const i = tabs.indexOf(document.activeElement);
  if (i === -1) return;
  const next = tabs[(i + (e.key === "ArrowLeft" ? 1 : -1) + tabs.length) % tabs.length];
  next.focus();
  showTab(next.dataset.tab);
});

// ---------- الصوت ----------
function setAudio(blob) {
  const problem = fileProblem(blob);
  if (problem) return setStatus(problem, true);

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
  if (starting) return;

  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    return setStatus("التسجيل يحتاج متصفحًا حديثًا وصفحة HTTPS.", true);
  }

  starting = true;
  refreshButtons();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    recorder = new MediaRecorder(stream);

    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = () => {
      clearInterval(timer);
      stream.getTracks().forEach(t => t.stop());
      setRecordingUI(false, "تم التسجيل. اضغط لإعادته.");
      setAudio(new Blob(chunks, { type: recorder.mimeType }));
      refreshButtons();
    };

    const started = Date.now();
    const tick = () => {
      const s = Math.floor((Date.now() - started) / 1000);
      setRecordingUI(true, `جارٍ التسجيل ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);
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
  const key = getKey($("key"));
  if (!key) {
    $("keyBox").open = true;
    setStatus("أدخل مفتاح Gemini API أولًا.", true);
    return $("key").focus();
  }

  busy = true;
  refreshButtons();
  setStatus("جارٍ التفريغ واستخراج المهام…");

  try {
    const { transcript, tasks } = await extractTasks(audioBlob, key, setStatus);

    await flushSave();
    const rec = { id: newId(), createdAt: Date.now(), transcript, tasks };
    loadRecording(rec);
    const saved = await persist(); // يحفظ التسجيل الجديد ويحذف الأقدم

    showTab("tasks");
    // عند فشل الحفظ تبقى رسالة الخطأ ظاهرة بدل رسالة النجاح
    if (saved) setStatus(tasks.length
      ? "تم. اضغط على أي مهمة لمراجعتها أو تعديلها."
      : "لم أجد مهام واضحة في التسجيل.");
  } catch (e) {
    setStatus(e.message, true);
  } finally {
    busy = false;
    refreshButtons();
  }
});

// ---------- الحفظ ----------
function collectTasks() {
  return [...document.querySelectorAll(".task")].map(card => {
    const v = n => card.querySelector(`[data-field="${n}"]`).value.trim();
    return {
      title: v("title"),
      description: v("description"),
      priority: v("priority") || "none",
      status: v("status") || "new",
      due_date: v("due_date") || null
    };
  });
}

async function refreshHistory() {
  const list = await listRecordings();
  renderCircles(list);
  return list;
}

// يرجع true إذا نجح الحفظ
async function persist() {
  if (!current) return true;
  current.transcript = $("transcript").value;
  current.tasks = collectTasks();
  try {
    await saveRecording(current);
    await pruneOld();
    await refreshHistory();
    return true;
  } catch {
    setStatus("تعذّر الحفظ في هذا المتصفح. المهام معروضة لكنها لن تُحفظ.", true);
    return false;
  }
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    await persist();
  }, 400);
}

// يحفظ التعديلات المعلّقة قبل تغيير التسجيل المفتوح
async function flushSave() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
    await persist();
  }
}

// لا نخسر آخر تعديل إذا أُغلقت الصفحة قبل انتهاء المؤقت
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushSave();
});

// تحذير قبل المغادرة أثناء التسجيل أو الاستخراج
window.addEventListener("beforeunload", e => {
  if (busy || recorder?.state === "recording") e.preventDefault();
});

function countLabel(n) {
  if (n === 0) return "بدون مهام";
  if (n === 1) return "مهمة واحدة";
  if (n === 2) return "مهمتان";
  return n <= 10 ? `${n} مهام` : `${n} مهمة`;
}

// لون الحد حسب أعلى أولوية في التسجيل
const ACCENT = { high: "#b3261e", medium: "#8a5a00", low: "#2e6b3f", none: "#17594a" };
const RANK = { high: 3, medium: 2, low: 1, none: 0 };

function accentOf(tasks = []) {
  const top = tasks.reduce((best, t) => (RANK[t.priority] ?? 0) > RANK[best] ? t.priority : best, "none");
  return ACCENT[top];
}

function renderCircles(list) {
  const box = $("circles");
  const fresh = new Set(list.filter(r => !shownIds.has(r.id)).map(r => r.id));

  box.replaceChildren(...list.map(r => {
    const d = new Date(r.createdAt);
    const title = (r.transcript || "").trim().split(/\s+/).slice(0, 4).join(" ") || "تسجيل بدون نص";
    const sub = d.toLocaleDateString("ar-LB", { day: "numeric", month: "short" }) + " · " +
      d.toLocaleTimeString("ar-LB", { hour: "2-digit", minute: "2-digit" });
    const n = r.tasks?.length || 0;

    const card = make("div", { className: "rcard" + (fresh.has(r.id) ? " fresh" : "") });
    card.dataset.id = r.id;
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", `${title}، ${countLabel(n)}`);
    card.style.setProperty("--accent", accentOf(r.tasks));

    const del = make("button", { type: "button", className: "rc-del", textContent: "×" });
    del.setAttribute("aria-label", "احذف هذا التسجيل");
    del.addEventListener("click", e => {
      e.stopPropagation();
      removeRecording(r.id, card);
    });

    card.append(
      make("span", { className: "rc-accent" }),
      make("strong", { className: "rc-title", textContent: title, dir: "auto" }),
      make("span", { className: "rc-sub", textContent: sub }),
      make("span", { className: "rc-meta", textContent: countLabel(n) }),
      del
    );

    card.addEventListener("click", () => openRecording(r.id));
    card.addEventListener("keydown", e => {
      if (e.target !== card) return; // حتى يعمل زر الحذف من لوحة المفاتيح
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openRecording(r.id);
      }
    });
    return card;
  }));

  shownIds = new Set(list.map(r => r.id));
  highlightCircle();
}

function highlightCircle() {
  document.querySelectorAll(".rcard").forEach(card => {
    const on = card.dataset.id === current?.id;
    card.classList.toggle("active", on);
    card.setAttribute("aria-pressed", String(on));
  });
}

function clearView() {
  current = null;
  $("transcript").value = "";
  $("tasks").replaceChildren();
  updateCount();
  highlightCircle();
}

async function removeRecording(id, card) {
  // نلغي أي حفظ معلّق حتى لا يُعاد حفظ التسجيل المحذوف
  const cancelSave = () => {
    if (current?.id !== id) return;
    clearTimeout(saveTimer);
    saveTimer = null;
  };

  if (current?.id !== id) await flushSave();
  card.classList.add("leaving");
  await new Promise(r => setTimeout(r, 260));

  cancelSave();

  let list;
  try {
    await deleteRecording(id);
    cancelSave();
    list = await refreshHistory();
  } catch {
    card.classList.remove("leaving");
    return setStatus("تعذّر حذف التسجيل.", true);
  }

  if (current?.id === id) {
    if (list.length) loadRecording(list[0]);
    else clearView();
  }
  setStatus("تم حذف التسجيل.");
}

async function openRecording(id) {
  await flushSave();
  const rec = await getRecording(id);
  if (!rec) return;
  loadRecording(rec);
  showTab("tasks");
}

// ---------- عرض التسجيل ----------
function loadRecording(rec) {
  current = {
    id: rec.id,
    createdAt: rec.createdAt,
    transcript: rec.transcript || "",
    tasks: rec.tasks || []
  };
  $("transcript").value = current.transcript;
  $("tasks").replaceChildren();
  current.tasks.forEach(t => addTask(t));
  updateCount();
  highlightCircle();
}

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
  card.setAttribute("name", "task");

  const title = make("input", { dir: "auto" });
  const desc = make("textarea", { dir: "auto", rows: 2 });
  const priority = make("select");
  for (const [value, text] of Object.entries(PRIORITY)) priority.append(new Option(text, value));
  const status = make("select");
  for (const [value, text] of Object.entries(STATUS)) status.append(new Option(text, value));
  const due = make("input", { type: "date" });

  const name = make("span", { className: "name", dir: "auto" });
  const meta = make("span", { className: "meta" });
  const del = make("button", { type: "button", className: "delete", textContent: "×" });
  del.addEventListener("click", e => {
    e.preventDefault();
    card.remove();
    updateCount();
    scheduleSave();
  });
  const summary = make("summary");
  summary.append(name, meta, del);

  const row = make("div", { className: "row" });
  row.append(
    field("الأولوية", priority, "priority", t.priority || "none"),
    field("الحالة", status, "status", t.status || "new"),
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
    if (status.value !== "new") parts.push(STATUS[status.value]);
    if (due.value) {
      parts.push(new Date(due.value + "T00:00").toLocaleDateString("ar-LB", {
        weekday: "short", day: "numeric", month: "numeric"
      }));
    }
    meta.textContent = parts.join(" · ");
    meta.className = `meta ${priority.value}`;
  };

  const onEdit = () => { refresh(); scheduleSave(); };
  fields.addEventListener("input", onEdit);
  fields.addEventListener("change", onEdit);
  // إذا تغيّرت الحالة، تُطبَّق الفلترة عند إغلاق المهمة لا أثناء تعديلها
  card.addEventListener("toggle", () => { if (!card.open) applyFilter(); });
  refresh();

  card.append(summary, fields);
  $("tasks").append(card);
  return { card, title };
}

// فلترة المهام حسب الحالة
function applyFilter() {
  const value = $("filter").value;
  const cards = [...document.querySelectorAll(".task")];
  cards.forEach(card => {
    const status = card.querySelector('[data-field="status"]').value;
    card.hidden = !card.open && value !== "all" && status !== value;
  });
  const nothingShown = cards.length > 0 && cards.every(card => card.hidden);
  $("filterEmpty").hidden = !nothingShown;
  $("tasks").hidden = nothingShown;
}

$("filter").addEventListener("change", applyFilter);

$("transcript").addEventListener("input", () => {
  if (!current) current = newRecord(); // نص مكتوب يدويًا بدون تسجيل
  scheduleSave();
});

$("add").addEventListener("click", async () => {
  if (!current) loadRecording(newRecord());
  showTab("tasks");
  // المهمة الجديدة حالتها "جديدة"، فلا تُخفِها الفلترة
  if ($("filter").value !== "new") $("filter").value = "all";
  const { card, title } = addTask();
  card.open = true;
  updateCount();
  title.focus();
  scheduleSave();
});

// ---------- النسخ ----------
function taskToLine(card) {
  const v = n => card.querySelector(`[data-field="${n}"]`).value.trim();
  const title = v("title");
  if (!title) return "";

  const extra = [];
  if (v("priority") !== "none") extra.push(`الأولوية: ${PRIORITY[v("priority")]}`);
  if (v("status") !== "new") extra.push(`الحالة: ${STATUS[v("status")]}`);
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

// ---------- بدء التشغيل ----------
async function init() {
  registerSW();
  requestPersist();
  try {
    const list = await refreshHistory();
    if (list.length && !current) loadRecording(list[0]);
  } catch {
    // التخزين غير متاح: يعمل التطبيق بدون حفظ
  }
  refreshButtons();
}

init();
