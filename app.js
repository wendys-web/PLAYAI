"use strict";
/* AI 模擬器 2.0 桌面版 — 獨立 PWA，資料只存手機，手機直連 OpenRouter。
   localStorage key 維持 ai-simulator-v1，第一版資料直接沿用。 */
const LS_KEY = "ai-simulator-v1";
const API_BASE = "https://openrouter.ai/api/v1";
const COLORS = ["#b85757", "#8d7a9e", "#5d7d9c", "#c98a4b", "#5f9279", "#a86a8a"];
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* MIGRATION-START（純函式，可在 node 抽出測試；勿在此區引用 document/localStorage） */
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
function defaultState() {
  const chatId = uid();
  return {
    apiKey: "",
    model: "",
    temperature: 0.9,
    maxTokens: 1600,
    contextMessages: 40,
    globalRules:
      "你是一位角色扮演模擬器主持人。\n" +
      "- 一律使用繁體中文回覆。\n" +
      "- 依已啟用的劇本進行演出，不跳出角色解釋規則。\n" +
      "- 每次回覆推進劇情，並在結尾留下讓玩家行動的空間。\n" +
      "- 不替玩家決定言行，只描寫玩家行動造成的結果。",
    scripts: [
      {
        id: uid(),
        title: "範例劇本（可刪除）",
        desc: "深夜便利商店的日常互動，關係慢慢升溫。",
        content:
          "近未來台北，雨季提早來臨。\n" +
          "阿澈，28 歲，夜班便利商店店員，嘴硬心軟。\n" +
          "深夜 11 點 47 分，玩家推開便利商店的門，門鈴響起，阿澈抬頭看了玩家一眼。\n" +
          "劇情以日常互動為主，關係慢慢升溫。",
        updatedAt: Date.now(),
      },
    ],
    chats: [
      {
        id: chatId,
        title: "新的聊天",
        model: "",
        notes: "",
        rules: "",
        scriptIds: [],
        messages: [],
        playerProfile: "",
        characterSetup: "",
        summary: "",
        summaryUpTo: 0,
        lastSummaryRound: 0,
        createdAt: Date.now(),
      },
    ],
    activeChatId: chatId,
    /* ---- 2.0 新增 ---- */
    contacts: [],      // {id,name,role,desc}
    events: [],        // {id,date,title,note,chatId}
    photos: [],        // {id,dataUrl,chatId,fav,ts,name}
    worldBooks: [],    // {id,title,content,enabled,updatedAt}
    msgThreads: [],    // {id,contactId,name,messages:[{role,content,ts}],unread,updatedAt}
    settings: {
      summaryEnabled: true,
      summaryEvery: 30,
      msgSimEnabled: true,
      bannerEnabled: true,
      voiceEnabled: false,
      storyWeather: "",
      wallpaper: "",
    },
  };
}
/* 把任何舊版/匯入的 state 補齊為 2.0 結構；既有欄位原值保留 */
function migrate(raw) {
  const d = defaultState();
  const s = raw && typeof raw === "object" ? raw : {};
  const out = { ...d, ...s };
  if (!Array.isArray(out.scripts)) out.scripts = [];
  out.scripts = out.scripts.map((x) => ({ desc: "", ...x }));
  if (!Array.isArray(out.chats) || !out.chats.length) out.chats = d.chats;
  out.chats = out.chats.map((c) => ({
    model: "", notes: "", rules: "", scriptIds: [], messages: [],
    playerProfile: "", characterSetup: "", summary: "", summaryUpTo: 0, lastSummaryRound: 0,
    ...c,
  }));
  if (!out.chats.find((c) => c.id === out.activeChatId)) out.activeChatId = out.chats[0].id;
  ["contacts", "events", "photos", "worldBooks", "msgThreads"].forEach((k) => {
    if (!Array.isArray(out[k])) out[k] = [];
  });
  out.worldBooks = out.worldBooks.map((w) => ({ enabled: true, ...w }));
  out.msgThreads = out.msgThreads.map((t) => ({ messages: [], unread: 0, ...t }));
  out.settings = { ...d.settings, ...(s.settings || {}) };
  return out;
}
/* MIGRATION-END */

let state;
try {
  state = migrate(JSON.parse(localStorage.getItem(LS_KEY)));
} catch (e) {
  state = defaultState();
}

let currentView = "home";
let currentThreadId = null;
let notesTab = "notes";
let abortCtrl = null;
let modelCache = null;
let calCursor = new Date(); calCursor.setDate(1);
let calSelected = null;
let galleryTab = "all";
let wizard = null;

function save() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(state));
    return true;
  } catch (e) {
    toast("儲存失敗：手機儲存空間可能已滿（圖庫照片最佔空間），請先匯出備份或刪照片");
    return false;
  }
}
const chat = () => state.chats.find((c) => c.id === state.activeChatId) || state.chats[0];
const scriptById = (id) => state.scripts.find((s) => s.id === id);
const enabledScripts = () => chat().scriptIds.map(scriptById).filter(Boolean);
const enabledWorldBooks = () => state.worldBooks.filter((w) => w.enabled);
const totalUnread = () => state.msgThreads.reduce((n, t) => n + (t.unread || 0), 0);
const colorFor = (name) => COLORS[[...String(name || "?")].reduce((a, ch) => a + ch.charCodeAt(0), 0) % COLORS.length];
const fmtTime = (ts) => new Date(ts).toLocaleTimeString("zh-TW", { hour: "numeric", minute: "2-digit" });
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

let toastTimer = null;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3000);
}
let bannerTimer = null;
function showBanner(title, text, onTap) {
  if (!state.settings.bannerEnabled) return;
  const b = $("#banner");
  b.innerHTML = `<strong>${esc(title)}</strong><span>${esc(text)}</span>`;
  b.hidden = false;
  b.onclick = () => { b.hidden = true; if (onTap) onTap(); };
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => (b.hidden = true), 5000);
}

/* ---------- 圖示（inline SVG，不載外部資源） ---------- */
const svg = (inner) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
const ICONS = {
  moon: svg('<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z"/><path d="M3 18c5 2.4 13 2.4 18-3" opacity=".55"/>'),
  person: svg('<circle cx="12" cy="8" r="3.6"/><path d="M4.5 20c1.4-3.4 4.2-5 7.5-5s6.1 1.6 7.5 5"/>'),
  book: svg('<path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.7A1.7 1.7 0 0 0 5 19.7z"/><path d="M5 19.5A1.5 1.5 0 0 1 6.5 18H19v3H6.5A1.5 1.5 0 0 1 5 19.5z"/>'),
  gear: svg('<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1"/>'),
  calendar: svg('<rect x="3.5" y="5" width="17" height="16" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>'),
  image: svg('<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><circle cx="9" cy="10" r="1.8"/><path d="M4 18l5-5 3.5 3.5L16 13l4 4"/>'),
  globe: svg('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.2 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.2-3.6-8.5s1.2-6.2 3.6-8.5z"/>'),
  folder: svg('<path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>'),
  bell: svg('<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 3h-15z"/><path d="M10 21a2.2 2.2 0 0 0 4 0"/>'),
  home: svg('<path d="M4 11l8-7 8 7"/><path d="M6 9.5V20h12V9.5"/>'),
  note: svg('<path d="M6 3.5h9L19 7v13.5H6z"/><path d="M14.5 3.5V7.5H19M9 12h6M9 16h6"/>'),
  spark: svg('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>'),
  chat: svg('<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v9A1.5 1.5 0 0 1 18.5 16H9l-5 4z"/>'),
  volume: svg('<path d="M4 10v4h3.5L12 18.5v-13L7.5 10z"/><path d="M15.5 9.5a3.6 3.6 0 0 1 0 5M18 7a7 7 0 0 1 0 10"/>'),
  layers: svg('<path d="M12 3.5l9 4.5-9 4.5-9-4.5z"/><path d="M3.5 12.5l8.5 4.2 8.5-4.2M3.5 16.5l8.5 4.2 8.5-4.2"/>'),
  info: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 7.8v.2"/>'),
  phone: svg('<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 17.8h2"/>'),
};

/* ---------- 導覽 ---------- */
function openApp(view) {
  currentView = view;
  const render = {
    home: renderHome, main: renderMain, scripts: renderScripts, contacts: renderContacts,
    calendar: renderCalendar, gallery: renderGallery, worldbook: renderWorldBooks,
    settings: renderSettings, messages: renderThreads, thread: renderThread,
    notes: renderNotes, wizard: renderWizard,
  }[view];
  if (render) render();
  const sc = $("#screen .scroll");
  if (sc && view !== "main" && view !== "thread") sc.scrollTop = 0;
}
function appHead(title, sub, actionsHtml) {
  return `<header class="app-head">
    <button class="home-btn" data-go-home aria-label="回桌面">${ICONS.home}</button>
    <h1>${esc(title)}${sub ? `<span class="sub">${esc(sub)}</span>` : ""}</h1>
    <div class="head-actions">${actionsHtml || ""}</div>
  </header>`;
}
function bindHomeBtn() {
  document.querySelectorAll("[data-go-home]").forEach((b) => b.addEventListener("click", () => openApp("home")));
}

/* ---------- 底部彈窗 ---------- */
function openSheet(title, html) {
  $("#sheetTitle").textContent = title;
  $("#sheetBody").innerHTML = html;
  $("#sheetBackdrop").hidden = false;
}
function closeSheet() {
  $("#sheetBackdrop").hidden = true;
  $("#sheetBody").innerHTML = "";
}
$("#sheetClose").addEventListener("click", closeSheet);
$("#sheetBackdrop").addEventListener("click", (e) => { if (e.target.id === "sheetBackdrop") closeSheet(); });

/* ---------- 桌面首頁 ---------- */
function iconBtn(view, label, tileInner, extraClass, badge) {
  return `<button class="app-icon ${extraClass || ""}" data-open="${view}">
    <span class="tile ${view === "messages" ? "tile-msg" : ""}">${tileInner}${badge ? `<span class="badge">${badge > 99 ? "99+" : badge}</span>` : ""}</span>
    <span class="label">${esc(label)}</span>
  </button>`;
}
function renderHome() {
  const now = new Date();
  const weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
  const dateText = `${now.getMonth() + 1}月${now.getDate()}日 ${weekdays[now.getDay()]}`;
  const timeText = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const weather = state.settings.storyWeather.trim();
  const unread = totalUnread();
  const wp = state.settings.wallpaper;
  $("#screen").innerHTML = `
  <div class="home" ${wp ? `style="background-image:url(${wp})"` : ""}>
    <div class="home-grid">
      ${iconBtn("main", "主線", ICONS.moon, "big")}
      ${iconBtn("messages", "訊息", `<span class="bubble">TALK</span>`, "", unread)}
      ${iconBtn("contacts", "聯絡人", ICONS.person)}
      ${iconBtn("scripts", "劇本", ICONS.book)}
      ${iconBtn("settings", "設定", ICONS.gear)}
    </div>
    <button class="clock-widget" id="clockWidget" aria-label="編輯劇情天氣">
      <div class="date">${esc(dateText)}</div>
      <div class="time">${esc(timeText)}</div>
      <div class="weather">${weather ? esc(weather) : "劇情天氣未設定 · 點我編輯"}</div>
    </button>
    <div class="home-grid">
      ${iconBtn("calendar", "日曆", ICONS.calendar)}
      ${iconBtn("gallery", "圖庫", ICONS.image)}
      ${iconBtn("worldbook", "世界書", ICONS.globe)}
      <button class="app-icon" id="toolsBtn">
        <span class="tile">${ICONS.folder}</span><span class="label">工具</span>
      </button>
    </div>
    <p class="home-note">「訊息」是劇情模擬，不是真實帳號</p>
    <div class="dock">
      ${iconBtn("messages", "通知", ICONS.bell, "", unread)}
      ${iconBtn("main", "主線", ICONS.moon)}
      ${iconBtn("contacts", "聯絡人", ICONS.person)}
      ${iconBtn("gallery", "圖庫", ICONS.image)}
    </div>
  </div>`;
  document.querySelectorAll("[data-open]").forEach((b) =>
    b.addEventListener("click", () => openApp(b.dataset.open))
  );
  $("#clockWidget").addEventListener("click", openWallpaperSheet);
  $("#toolsBtn").addEventListener("click", openToolsFolder);
}
function openToolsFolder() {
  const el = document.createElement("div");
  el.className = "folder-backdrop";
  el.innerHTML = `<div class="folder-panel">
    <h2>工具</h2>
    <div class="folder-grid">
      ${iconBtn("notes", "筆記與規則", ICONS.note)}
      <button class="app-icon" data-tool="backup"><span class="tile">${ICONS.layers}</span><span class="label">備份</span></button>
      <button class="app-icon" data-tool="about"><span class="tile">${ICONS.info}</span><span class="label">使用說明</span></button>
      <button class="app-icon" data-tool="params"><span class="tile">${ICONS.spark}</span><span class="label">生成參數</span></button>
    </div>
  </div>`;
  document.body.appendChild(el);
  el.addEventListener("click", (e) => { if (e.target === el) el.remove(); });
  el.querySelectorAll("[data-open]").forEach((b) =>
    b.addEventListener("click", () => { el.remove(); openApp(b.dataset.open); })
  );
  el.querySelectorAll("[data-tool]").forEach((b) =>
    b.addEventListener("click", () => {
      el.remove();
      ({ backup: openBackupSheet, about: openAboutSheet, params: openParamsSheet })[b.dataset.tool]();
    })
  );
}
/* 時鐘每分鐘更新（只在桌面時） */
setInterval(() => { if (currentView === "home") renderHome(); }, 30000);

/* ---------- system prompt 組合 ---------- */
function buildSystemPrompt() {
  const c = chat();
  const parts = [];
  if (state.globalRules.trim()) parts.push("【全域文風與回覆規則】\n" + state.globalRules.trim());
  if (c.rules.trim()) parts.push("【本聊天專屬規則】\n" + c.rules.trim());
  enabledScripts().forEach((s) => parts.push(`【劇本：${s.title}】\n` + s.content.trim()));
  enabledWorldBooks().forEach((w) => parts.push(`【世界書：${w.title}】\n` + w.content.trim()));
  if (c.playerProfile.trim()) parts.push("【玩家資料】\n" + c.playerProfile.trim());
  if (c.characterSetup.trim()) parts.push("【角色設定】\n" + c.characterSetup.trim());
  if (c.summary.trim()) parts.push("【劇情總結（先前進度）】\n" + c.summary.trim());
  if (c.notes.trim())
    parts.push("【玩家筆記】以下是玩家記錄的重要資訊，演出時必須參考並保持一致：\n" + c.notes.trim());
  return parts.join("\n\n");
}
function requireApi() {
  if (!state.apiKey.trim()) {
    toast("請先到「設定 → AI 介面」填入 OpenRouter API key");
    openApp("settings");
    return null;
  }
  const model = (chat().model || state.model || "").trim();
  if (!model) {
    toast("請先到「設定 → AI 介面」選擇模型");
    openApp("settings");
    return null;
  }
  return model;
}
/* 非串流呼叫（總結、擷取、訊息模擬用） */
async function aiCall(messages, opts) {
  const model = (opts && opts.model) || requireApi();
  if (!model) throw new Error("尚未設定 API key 或模型");
  const res = await fetch(API_BASE + "/chat/completions", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + state.apiKey.trim(),
      "Content-Type": "application/json",
      "X-Title": "AI Simulator PWA",
    },
    body: JSON.stringify({
      model, messages,
      temperature: Number(state.temperature),
      max_tokens: (opts && opts.maxTokens) || Number(state.maxTokens) || undefined,
    }),
  });
  if (!res.ok) {
    let detail = "";
    try { detail = (await res.json())?.error?.message || ""; } catch (e) {}
    throw new Error(`OpenRouter 回應 ${res.status}${detail ? "：" + detail : ""}`);
  }
  const j = await res.json();
  const text = j.choices?.[0]?.message?.content || "";
  if (!text.trim()) throw new Error("模型沒有回覆內容，請換個模型或再試一次");
  return text;
}
/* 從模型回覆中抽 JSON（容忍 code fence 與前後贅字） */
function extractJson(text) {
  const cleaned = String(text).replace(/```(?:json)?/gi, "").trim();
  const start = Math.min(...["[", "{"].map((ch) => { const i = cleaned.indexOf(ch); return i < 0 ? 1e9 : i; }));
  if (start > 1e8) throw new Error("回覆中找不到 JSON");
  const end = Math.max(cleaned.lastIndexOf("]"), cleaned.lastIndexOf("}"));
  return JSON.parse(cleaned.slice(start, end + 1));
}

/* ---------- 語音朗讀（瀏覽器 TTS） ---------- */
function speak(text) {
  if (!("speechSynthesis" in window)) return toast("這台裝置的瀏覽器不支援語音朗讀");
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(String(text).replace(/[*#>`]/g, ""));
  u.lang = "zh-TW";
  const v = speechSynthesis.getVoices().find((x) => x.lang && x.lang.toLowerCase().startsWith("zh"));
  if (v) u.voice = v;
  speechSynthesis.speak(u);
}

/* ---------- 主線 ---------- */
function renderMain() {
  const c = chat();
  $("#screen").innerHTML = `
    ${appHead("主線", c.title, `
      <button class="pill-btn" id="chatPickerBtn">切換聊天</button>
      <button class="pill-btn" id="mainNotesBtn">筆記</button>`)}
    <div class="scroll" id="mainScroll">
      <button class="context-bar" id="contextBar"></button>
      <div id="messages" class="messages"></div>
      <div id="emptyChat" class="empty" hidden>
        <div class="glyph">${ICONS.moon}</div>
        <p class="empty-title">還沒有進行中的劇本</p>
        <p class="empty-text">去「劇本」新建或匯入劇本，填好資料、<br>完成 AI 配置後，就會在這裡開始。</p>
        <button class="pill-btn rose" id="goScriptsBtn" style="padding:12px 26px;font-size:15px">打開劇本</button>
      </div>
    </div>
    <div class="composer">
      <textarea id="input" rows="1" placeholder="輸入你的行動或對白…"></textarea>
      <button id="sendBtn" class="send-btn" type="button" aria-label="送出">↑</button>
      <button id="stopBtn" class="send-btn stop" type="button" aria-label="停止生成" hidden>■</button>
    </div>`;
  bindHomeBtn();
  $("#chatPickerBtn").addEventListener("click", openChatPicker);
  $("#mainNotesBtn").addEventListener("click", () => { notesTab = "notes"; openApp("notes"); });
  $("#contextBar").addEventListener("click", openSummarySheet);
  const go = $("#goScriptsBtn");
  if (go) go.addEventListener("click", () => openApp("scripts"));
  $("#sendBtn").addEventListener("click", sendMain);
  $("#stopBtn").addEventListener("click", () => abortCtrl?.abort());
  const input = $("#input");
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 120) + "px";
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) sendMain();
  });
  renderMessages(true);
}
function renderContextBar() {
  const c = chat();
  const model = c.model || state.model || "未選模型";
  const el = $("#contextBar");
  if (el) el.textContent = `${c.title} · 劇本 ${enabledScripts().length} 份 · 世界書 ${enabledWorldBooks().length} 本 · 筆記 ${c.notes.length} 字 · ${model}（點我看總結）`;
}
function renderMessages(scrollBottom) {
  const box = $("#messages");
  if (!box) return;
  const c = chat();
  renderContextBar();
  $("#emptyChat").hidden = c.messages.length > 0;
  const LIMIT = 200;
  const offset = Math.max(0, c.messages.length - LIMIT);
  const shown = c.messages.slice(offset);
  box.innerHTML =
    (offset ? `<p class="hint center">僅顯示最近 ${LIMIT} 則（共 ${c.messages.length} 則）</p>` : "") +
    shown.map((m, k) => {
      const i = offset + k;
      const isUser = m.role === "user";
      const regen = !isUser && i === c.messages.length - 1 && !abortCtrl
        ? `<button data-act="regen">重新生成</button>` : "";
      const voice = !isUser && state.settings.voiceEnabled
        ? `<button data-act="speak">朗讀</button>` : "";
      return `<div class="msg ${isUser ? "user" : "assistant"}" data-i="${i}">
        <div class="node"><i style="background:${isUser ? COLORS[0] : COLORS[2]}"></i></div>
        <div class="body">
          <div class="meta">${isUser ? "玩家" : "AI"} · ${fmtTime(m.ts)}</div>
          <div class="text">${esc(m.content)}</div>
          ${m.usage ? `<div class="usage">${esc(m.usage)}</div>` : ""}
          <div class="actions"><button data-act="copy">複製</button>${voice}${regen}<button data-act="del">刪除</button></div>
        </div>
      </div>`;
    }).join("");
  box.querySelectorAll("[data-act]").forEach((btn) =>
    btn.addEventListener("click", () =>
      messageAction(btn.dataset.act, Number(btn.closest(".msg").dataset.i)))
  );
  if (scrollBottom) {
    const sc = $("#mainScroll");
    if (sc) sc.scrollTop = sc.scrollHeight;
  }
}
function messageAction(act, i) {
  const c = chat();
  if (act === "copy") {
    navigator.clipboard?.writeText(c.messages[i].content).then(() => toast("已複製"), () => toast("複製失敗"));
  } else if (act === "speak") {
    speak(c.messages[i].content);
  } else if (act === "del") {
    c.messages.splice(i, 1);
    save();
    renderMessages(false);
  } else if (act === "regen") {
    c.messages.splice(i, 1);
    save();
    generateMain();
  }
}
function sendMain() {
  const input = $("#input");
  const text = input.value.trim();
  if (!text || abortCtrl) return;
  const c = chat();
  c.messages.push({ role: "user", content: text, ts: Date.now() });
  if (c.title === "新的聊天") c.title = text.slice(0, 18);
  input.value = "";
  input.style.height = "auto";
  save();
  generateMain();
}
async function generateMain() {
  const c = chat();
  const model = requireApi();
  if (!model) { renderMessages(true); return; }
  renderMessages(false);
  const box = $("#messages");
  $("#emptyChat").hidden = true;
  const pending = document.createElement("div");
  pending.className = "msg assistant";
  pending.innerHTML = `<div class="node"><i style="background:${COLORS[2]}"></i></div>
    <div class="body"><div class="meta">AI</div>
    <div class="text typing"><i></i><i></i><i></i></div></div>`;
  box.appendChild(pending);
  const sc = $("#mainScroll");
  if (sc) sc.scrollTop = sc.scrollHeight;
  const pendingText = pending.querySelector(".text");

  const history = c.messages
    .slice(-Math.max(2, state.contextMessages || 40))
    .map((m) => ({ role: m.role, content: m.content }));
  const messages = [{ role: "system", content: buildSystemPrompt() }, ...history];

  abortCtrl = new AbortController();
  $("#sendBtn").hidden = true;
  $("#stopBtn").hidden = false;
  let full = "";
  let usageText = "";
  let completed = false;
  try {
    const res = await fetch(API_BASE + "/chat/completions", {
      method: "POST",
      signal: abortCtrl.signal,
      headers: {
        Authorization: "Bearer " + state.apiKey.trim(),
        "Content-Type": "application/json",
        "X-Title": "AI Simulator PWA",
      },
      body: JSON.stringify({
        model, messages, stream: true,
        temperature: Number(state.temperature),
        max_tokens: Number(state.maxTokens) || undefined,
        usage: { include: true },
      }),
    });
    if (!res.ok) {
      let detail = "";
      try { detail = (await res.json())?.error?.message || ""; } catch (e) {}
      throw new Error(`OpenRouter 回應 ${res.status}${detail ? "：" + detail : ""}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    pendingText.classList.remove("typing");
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith("data:")) continue;
        const data = t.slice(5).trim();
        if (data === "[DONE]") continue;
        try {
          const j = JSON.parse(data);
          const delta = j.choices?.[0]?.delta?.content || "";
          if (delta) {
            full += delta;
            pendingText.textContent = full;
            if (sc) sc.scrollTop = sc.scrollHeight;
          }
          if (j.usage) {
            const u = j.usage;
            usageText =
              `輸入 ${u.prompt_tokens ?? "?"} · 輸出 ${u.completion_tokens ?? "?"} tokens` +
              (u.cost != null ? ` · 約 US$${Number(u.cost).toFixed(4)}` : "");
          }
        } catch (e) {}
      }
    }
    if (!full.trim()) throw new Error("模型沒有回覆內容，請換個模型或再試一次");
    c.messages.push({ role: "assistant", content: full, ts: Date.now(), usage: usageText });
    save();
    completed = true;
  } catch (err) {
    if (err.name === "AbortError") {
      if (full.trim()) {
        c.messages.push({ role: "assistant", content: full, ts: Date.now(), usage: usageText });
        save();
      }
      toast("已停止生成");
    } else {
      toast(err.message || "連線失敗，請檢查網路與 API key");
    }
  } finally {
    abortCtrl = null;
    if (currentView === "main") {
      const draft = $("#input")?.value || "";
      renderMain();
      if (draft) $("#input").value = draft;
      renderMessages(true);
    }
  }
  if (completed) maybeAutoSummary();
}

/* ---------- 自動 / 手動總結 ---------- */
const roundsOf = (c) => Math.min(
  c.messages.filter((m) => m.role === "user").length,
  c.messages.filter((m) => m.role === "assistant").length
);
async function summarizeChat(manual) {
  const c = chat();
  if (!c.messages.length) { if (manual) toast("還沒有訊息可以總結"); return false; }
  const recent = c.messages.slice(c.summaryUpTo || 0)
    .map((m) => `${m.role === "user" ? "玩家" : "AI"}：${m.content}`).join("\n\n");
  const prompt =
    "請把以下角色扮演劇情整理成精簡的劇情總結，保留人物關係、重要事件、承諾、物品與未解伏筆，使用繁體中文條列，不要加入新劇情。\n\n" +
    (c.summary ? "【先前總結】\n" + c.summary + "\n\n" : "") +
    "【新增對話】\n" + (recent || "（無）");
  try {
    const text = await aiCall(
      [{ role: "system", content: "你是劇情記錄員，只做忠實總結。" }, { role: "user", content: prompt }],
      { maxTokens: 1200 }
    );
    c.summary = text.trim();
    c.summaryUpTo = c.messages.length;
    c.lastSummaryRound = roundsOf(c);
    save();
    toast("劇情總結已更新");
    return true;
  } catch (err) {
    toast("總結失敗（不影響聊天）：" + (err.message || "連線問題"));
    return false;
  }
}
function maybeAutoSummary() {
  const s = state.settings;
  if (!s.summaryEnabled || !s.summaryEvery) return;
  const c = chat();
  if (roundsOf(c) - (c.lastSummaryRound || 0) >= Number(s.summaryEvery)) {
    summarizeChat(false);
  }
}
function openSummarySheet() {
  const c = chat();
  openSheet("目前劇情總結", `
    <p class="hint" style="margin-top:6px">「${esc(c.title)}」共 ${roundsOf(c)} 回合。總結會併入之後每回合的 prompt，幫助 AI 記住長劇情。</p>
    <div class="summary-box">${c.summary ? esc(c.summary) : "尚未有總結。可以在這裡手動產生，或到「設定 → 主線劇情」開啟每 N 回合自動總結。"}</div>
    <div class="row-btns">
      <button class="pill-btn rose" id="sumNow">立即總結</button>
      <button class="pill-btn ghost" id="sumClose">關閉</button>
    </div>`);
  $("#sumClose").addEventListener("click", closeSheet);
  $("#sumNow").addEventListener("click", async (e) => {
    e.target.disabled = true;
    e.target.textContent = "總結中…";
    if (await summarizeChat(true)) openSummarySheet();
    else { e.target.disabled = false; e.target.textContent = "立即總結"; }
  });
}

/* ---------- 聊天切換 ---------- */
function newChatObj(title) {
  return {
    id: uid(), title: title || "新的聊天", model: "", notes: "", rules: "",
    scriptIds: [], messages: [], playerProfile: "", characterSetup: "",
    summary: "", summaryUpTo: 0, lastSummaryRound: 0, createdAt: Date.now(),
  };
}
function openChatPicker() {
  const rows = state.chats.slice(0, 100).map((c, i) => `
    <div class="list-row ${c.id === state.activeChatId ? "on" : ""}" data-id="${c.id}">
      <span class="avatar" style="width:38px;height:38px;font-size:15px;background:${COLORS[i % COLORS.length]}">${esc(c.title.slice(0, 1) || "聊")}</span>
      <span class="info"><strong>${esc(c.title)}</strong>
      <small>${c.messages.length} 則訊息 · 劇本 ${c.scriptIds.length} 份${c.summary ? " · 已有總結" : ""}</small></span>
      <button class="icon-btn" data-op="rename" aria-label="重新命名">✎</button>
      <button class="icon-btn" data-op="del" aria-label="刪除聊天">🗑</button>
    </div>`).join("");
  openSheet("切換聊天", `
    <div class="list-rows">${rows}</div>
    <div class="row-btns"><button class="pill-btn rose" id="newChatBtn">＋ 新聊天</button></div>`);
  $("#newChatBtn").addEventListener("click", () => {
    const c = newChatObj();
    state.chats.unshift(c);
    state.activeChatId = c.id;
    save();
    closeSheet();
    openApp("main");
  });
  $("#sheetBody").querySelectorAll(".list-row").forEach((row) => {
    row.addEventListener("click", (e) => {
      const id = row.dataset.id;
      const op = e.target.closest("[data-op]")?.dataset.op;
      const c = state.chats.find((x) => x.id === id);
      if (op === "rename") {
        const name = prompt("聊天名稱", c.title);
        if (name?.trim()) { c.title = name.trim(); save(); openChatPicker(); }
      } else if (op === "del") {
        if (state.chats.length <= 1) return toast("至少保留一個聊天");
        if (confirm(`刪除聊天「${c.title}」？訊息、玩家筆記與總結會一起刪除。`)) {
          state.chats = state.chats.filter((x) => x.id !== id);
          if (state.activeChatId === id) state.activeChatId = state.chats[0].id;
          save();
          openChatPicker();
        }
      } else {
        state.activeChatId = id;
        save();
        closeSheet();
        openApp(currentView === "settings" ? "main" : currentView);
      }
    });
  });
}

/* ---------- 筆記與規則 ---------- */
const NOTES_META = {
  notes: {
    label: "玩家筆記",
    hint: () => `「${chat().title}」專屬。每次送出訊息時 AI 都會讀取這裡，適合記人物關係、進度、重要承諾。`,
    placeholder: "例如：\n- 主角與阿澈已約好週五去夜市\n- 阿澈怕打雷，不要讓他主動提起家人\n- 目前持有物品：舊車票、雨傘",
    get: () => chat().notes,
    set: (v) => (chat().notes = v),
  },
  chatRules: {
    label: "本聊天規則",
    hint: () => `只套用在「${chat().title}」，會蓋過或補充全域文風。`,
    placeholder: "例如：\n- 回覆控制在 300 字內\n- 每回合結尾給 3 個行動選項\n- 對白用「」，內心戲用（）",
    get: () => chat().rules,
    set: (v) => (chat().rules = v),
  },
  globalRules: {
    label: "全域文風",
    hint: () => "套用到所有聊天。文風、敘事視角、回覆格式等基本規則放這裡。",
    placeholder: "例如：使用繁體中文、第二人稱敘事、不要替玩家做決定…",
    get: () => state.globalRules,
    set: (v) => (state.globalRules = v),
  },
};
function renderNotes() {
  const meta = NOTES_META[notesTab];
  $("#screen").innerHTML = `
    ${appHead("筆記與規則", chat().title)}
    <div class="scroll">
      <div class="segmented">
        ${Object.entries(NOTES_META).map(([k, m]) =>
          `<button type="button" class="seg ${k === notesTab ? "active" : ""}" data-notes-tab="${k}">${m.label}</button>`).join("")}
      </div>
      <p class="hint">${esc(meta.hint())}</p>
      <textarea id="notesEditor" class="big-editor" placeholder="${esc(meta.placeholder)}">${esc(meta.get())}</textarea>
      <p class="save-state" id="notesSaveState">自動儲存於手機 · ${meta.get().length} 字</p>
    </div>`;
  bindHomeBtn();
  document.querySelectorAll("[data-notes-tab]").forEach((b) =>
    b.addEventListener("click", () => { notesTab = b.dataset.notesTab; renderNotes(); })
  );
  let timer = null;
  $("#notesEditor").addEventListener("input", (e) => {
    NOTES_META[notesTab].set(e.target.value);
    $("#notesSaveState").textContent = `儲存中… · ${e.target.value.length} 字`;
    clearTimeout(timer);
    timer = setTimeout(() => {
      save();
      const el = $("#notesSaveState");
      if (el) el.textContent = `已自動儲存 · ${e.target.value.length} 字`;
    }, 400);
  });
}

/* ---------- 劇本 ---------- */
function renderScripts() {
  const c = chat();
  $("#screen").innerHTML = `
    ${appHead("劇本", `目前聊天：${c.title}`, `
      <button class="pill-btn" id="importScriptBtn">匯入</button>
      <input id="scriptFile" type="file" accept=".txt,.md,.markdown,.json,text/plain,application/json" multiple hidden>`)}
    <div class="scroll">
      <p class="hint">自建劇本可編輯、複製、刪除；開關決定「${esc(c.title)}」是否使用該劇本。「已配置」表示目前聊天已啟用。</p>
      <div class="toolbar"><input id="scriptSearch" class="search" type="search" placeholder="搜尋劇本"></div>
      <div class="card-list" id="scriptList"></div>
    </div>`;
  bindHomeBtn();
  $("#importScriptBtn").addEventListener("click", () => $("#scriptFile").click());
  $("#scriptFile").addEventListener("change", importScriptFiles);
  $("#scriptSearch").addEventListener("input", renderScriptCards);
  renderScriptCards();
}
function renderScriptCards() {
  const q = ($("#scriptSearch")?.value || "").trim().toLowerCase();
  const c = chat();
  const list = state.scripts.filter(
    (s) => !q || s.title.toLowerCase().includes(q) || (s.desc || "").toLowerCase().includes(q) || s.content.toLowerCase().includes(q)
  );
  const box = $("#scriptList");
  if (!box) return;
  box.innerHTML = `
    <button class="new-card" id="newScriptCard">
      <span class="plus">＋</span>
      <span><strong>新建劇本</strong>
      <small>貼上文遊指令、自己寫一個，或用上方「匯入」載入 TXT／MD／JSON</small></span>
    </button>` +
    list.slice(0, 100).map((s) => {
      const on = c.scriptIds.includes(s.id);
      return `<div class="script-card" data-id="${s.id}">
        <div class="top"><h3>${esc(s.title)}</h3>
          ${on ? `<span class="tag ok">✓ 已配置</span>` : ""}
        </div>
        ${s.desc ? `<p class="desc">${esc(s.desc)}</p>` : ""}
        <p class="meta">${s.content.length} 字 · ${new Date(s.updatedAt).toLocaleDateString("zh-TW")}</p>
        <div class="row">
          <button class="start" data-op="start">▶ 開始新遊戲</button>
          <button class="switch ${on ? "on" : ""}" data-op="toggle" aria-label="目前聊天是否使用此劇本"></button>
          <button class="icon-btn" data-op="edit" aria-label="編輯劇本">✎</button>
          <button class="icon-btn" data-op="dup" aria-label="複製劇本">⧉</button>
          <button class="icon-btn" data-op="del" aria-label="刪除劇本">🗑</button>
        </div>
      </div>`;
    }).join("") +
    (list.length > 100 ? `<p class="hint center">僅顯示前 100 份（共 ${list.length} 份），請用搜尋縮小範圍</p>` : "") +
    (!list.length ? `<p class="hint center">沒有符合的劇本。</p>` : "");
  $("#newScriptCard").addEventListener("click", () => openScriptEditor(null));
  box.querySelectorAll(".script-card").forEach((card) => {
    card.addEventListener("click", (e) => {
      const id = card.dataset.id;
      const op = e.target.closest("[data-op]")?.dataset.op;
      if (!op) return;
      if (op === "toggle") {
        const ids = chat().scriptIds;
        const i = ids.indexOf(id);
        if (i >= 0) ids.splice(i, 1); else ids.push(id);
        save();
        renderScriptCards();
      } else if (op === "dup") {
        const s = scriptById(id);
        state.scripts.unshift({ ...s, id: uid(), title: s.title + "（複本）", updatedAt: Date.now() });
        save();
        renderScriptCards();
        toast("已複製劇本");
      } else if (op === "del") {
        const s = scriptById(id);
        if (confirm(`刪除劇本「${s.title}」？所有聊天都會取消使用它。`)) {
          state.scripts = state.scripts.filter((x) => x.id !== id);
          state.chats.forEach((ch) => (ch.scriptIds = ch.scriptIds.filter((x) => x !== id)));
          save();
          renderScriptCards();
          toast("已刪除");
        }
      } else if (op === "edit") {
        openScriptEditor(id);
      } else if (op === "start") {
        startWizard(id);
      }
    });
  });
}
async function importScriptFiles(e) {
  const files = [...e.target.files];
  let added = 0;
  for (const f of files) {
    try {
      const text = await f.text();
      if (f.name.toLowerCase().endsWith(".json")) {
        const j = JSON.parse(text);
        const items = Array.isArray(j) ? j : j.scripts || [j];
        items.forEach((it) => {
          if (it && (it.content || it.text)) {
            state.scripts.unshift({
              id: uid(),
              title: it.title || it.name || f.name.replace(/\.json$/i, ""),
              desc: it.desc || it.description || "",
              content: String(it.content || it.text),
              updatedAt: Date.now(),
            });
            added++;
          }
        });
      } else {
        state.scripts.unshift({
          id: uid(),
          title: f.name.replace(/\.(txt|md|markdown)$/i, ""),
          desc: "",
          content: text,
          updatedAt: Date.now(),
        });
        added++;
      }
    } catch (err) {
      toast(`「${f.name}」讀取失敗`);
    }
  }
  e.target.value = "";
  save();
  renderScriptCards();
  if (added) toast(`已匯入 ${added} 份劇本，記得打開開關或按「開始新遊戲」`);
}
function openScriptEditor(id) {
  const s = id ? scriptById(id) : { title: "", desc: "", content: "" };
  openSheet(id ? "編輯劇本" : "新建劇本", `
    <div class="field"><label>劇本名稱</label>
      <input id="seTitle" class="text-input" value="${esc(s.title)}" placeholder="例如：所以和黑粉結婚了"></div>
    <div class="field"><label>簡介（一句話，顯示在卡片上）</label>
      <input id="seDesc" class="text-input" value="${esc(s.desc || "")}" placeholder="例如：勢利眼糊團愛豆與偏執私生粉頭的名利場博弈"></div>
    <div class="field"><label>劇本內容（世界觀／角色／開場）</label>
      <textarea id="seContent" class="text-input" style="min-height:280px" placeholder="貼上角色設定、世界觀、開場、事件規則…">${esc(s.content)}</textarea>
      <p class="note" id="seCount"></p></div>
    <div class="row-btns">
      <button class="pill-btn rose" id="seSave">儲存</button>
      <button class="pill-btn ghost" id="seCancel">取消</button>
    </div>`);
  const count = () => ($("#seCount").textContent = `${$("#seContent").value.length} 字`);
  $("#seContent").addEventListener("input", count);
  count();
  $("#seCancel").addEventListener("click", closeSheet);
  $("#seSave").addEventListener("click", () => {
    const title = $("#seTitle").value.trim() || "未命名劇本";
    const desc = $("#seDesc").value.trim();
    const content = $("#seContent").value;
    if (id) {
      Object.assign(scriptById(id), { title, desc, content, updatedAt: Date.now() });
    } else {
      const ns = { id: uid(), title, desc, content, updatedAt: Date.now() };
      state.scripts.unshift(ns);
      chat().scriptIds.push(ns.id);
    }
    save();
    closeSheet();
    if (currentView === "scripts") renderScriptCards();
    toast("已儲存劇本");
  });
}

/* ---------- 開始新遊戲精靈 ---------- */
const WIZARD_STEPS = ["世界觀", "我的資料", "角色設定", "自訂指導", "AI 配置"];
function startWizard(scriptId) {
  const s = scriptById(scriptId);
  wizard = {
    scriptId, step: 0,
    playerProfile: "", characterSetup: "", rules: "",
    model: "", autoOpen: true,
  };
  openApp("wizard");
}
function renderWizard() {
  if (!wizard) return openApp("scripts");
  const s = scriptById(wizard.scriptId);
  if (!s) return openApp("scripts");
  const step = wizard.step;
  let body = "";
  if (step === 0) {
    body = `<div class="wizard-card">
      <h3 style="margin:0 0 6px;font-size:19px">${esc(s.title)}</h3>
      ${s.desc ? `<p class="hint" style="margin:0 0 12px">${esc(s.desc)}</p>` : ""}
      <div class="world">${esc(s.content)}</div>
      <p class="hint">世界觀內容來自劇本本身；要修改請回劇本卡按 ✎。</p>
    </div>`;
  } else if (step === 1) {
    body = `<div class="wizard-card"><div class="field" style="margin:0">
      <label>我的資料（玩家扮演的角色）</label>
      <textarea id="wzField" class="text-input" style="min-height:220px" placeholder="姓名、年齡、身分、性格、外貌、背景…">${esc(wizard.playerProfile)}</textarea>
      <p class="note">會存進新聊天的玩家資料，每回合送給 AI。</p></div></div>`;
  } else if (step === 2) {
    body = `<div class="wizard-card"><div class="field" style="margin:0">
      <label>角色設定（主要 NPC／對手戲角色）</label>
      <textarea id="wzField" class="text-input" style="min-height:220px" placeholder="角色姓名、性格、與玩家的關係、說話方式…">${esc(wizard.characterSetup)}</textarea>
      <p class="note">劇本裡已寫的角色不用重複，這裡補你想特別指定的部分。</p></div></div>`;
  } else if (step === 3) {
    body = `<div class="wizard-card"><div class="field" style="margin:0">
      <label>自訂指導（本聊天的文風與規則）</label>
      <textarea id="wzField" class="text-input" style="min-height:220px" placeholder="例如：回覆 400 字內、第二人稱、結尾給 3 個選項、不要替我做決定…">${esc(wizard.rules)}</textarea>
      <p class="note">留空也可以，之後在「筆記與規則 → 本聊天規則」隨時能改。</p></div></div>`;
  } else {
    body = `<div class="wizard-card">
      <div class="field" style="margin-top:0"><label>本聊天模型（留空＝用預設模型）</label>
        <input id="wzModel" class="text-input" value="${esc(wizard.model)}" placeholder="${esc(state.model || "尚未設定預設模型")}"></div>
      <label class="check-row"><input type="checkbox" id="wzAuto" ${wizard.autoOpen ? "checked" : ""}> 建立後自動送出開場，讓 AI 先演出</label>
      <p class="hint">API key 與預設模型在「設定 → AI 介面」管理。${state.apiKey ? "" : "<strong>目前尚未填 API key</strong>，可以先建立聊天，之後再填。"}</p>
    </div>`;
  }
  $("#screen").innerHTML = `
    ${appHead("開始新遊戲", s.title)}
    <div class="scroll">
      <div class="wizard-steps">${WIZARD_STEPS.map((_, i) => `<i class="${i <= step ? "on" : ""}"></i>`).join("")}</div>
      <div class="wizard-labels">${WIZARD_STEPS.map((label, i) =>
        i === step ? `<b>${label}</b>` : `<span>${label}</span>`).join("")}</div>
      ${body}
    </div>
    <div class="wizard-nav">
      <button class="back" id="wzBack">${step === 0 ? "取消" : "上一步"}</button>
      <button class="next" id="wzNext">${step === WIZARD_STEPS.length - 1 ? "建立並開始" : "下一步 ›"}</button>
    </div>`;
  bindHomeBtn();
  const collect = () => {
    const f = $("#wzField");
    if (f) {
      if (step === 1) wizard.playerProfile = f.value;
      if (step === 2) wizard.characterSetup = f.value;
      if (step === 3) wizard.rules = f.value;
    }
    if (step === 4) {
      wizard.model = $("#wzModel").value.trim();
      wizard.autoOpen = $("#wzAuto").checked;
    }
  };
  $("#wzBack").addEventListener("click", () => {
    collect();
    if (step === 0) { wizard = null; openApp("scripts"); }
    else { wizard.step--; renderWizard(); }
  });
  $("#wzNext").addEventListener("click", () => {
    collect();
    if (step < WIZARD_STEPS.length - 1) { wizard.step++; renderWizard(); return; }
    const c = newChatObj(s.title);
    c.scriptIds = [s.id];
    c.playerProfile = wizard.playerProfile.trim();
    c.characterSetup = wizard.characterSetup.trim();
    c.rules = wizard.rules.trim();
    c.model = wizard.model;
    const autoOpen = wizard.autoOpen;
    wizard = null;
    state.chats.unshift(c);
    state.activeChatId = c.id;
    save();
    openApp("main");
    if (autoOpen) {
      c.messages.push({ role: "user", content: "（開始遊戲）請依劇本與設定開場。", ts: Date.now() });
      save();
      generateMain();
    } else {
      toast("新聊天已建立");
    }
  });
}

/* ---------- 聯絡人 / 角色卡 ---------- */
function renderContacts() {
  $("#screen").innerHTML = `
    ${appHead("聯絡人", "", `<button class="pill-btn" id="aiContactsBtn">AI 整理人物</button>`)}
    <div class="scroll">
      <div class="big-title">聯絡人</div>
      <div class="toolbar"><input id="contactSearch" class="search" type="search" placeholder="搜尋"></div>
      <div id="contactList"></div>
      <div class="row-btns"><button class="pill-btn rose" id="newContactBtn">＋ 新增聯絡人</button></div>
      <p class="hint">在「主線」開始劇本後，可按右上「AI 整理人物」，讓 AI 從劇本與聊天中整理人物到這裡；整理結果可以再手動修改。點聯絡人可開啟訊息模擬對話。</p>
    </div>`;
  bindHomeBtn();
  $("#contactSearch").addEventListener("input", renderContactRows);
  $("#newContactBtn").addEventListener("click", () => openContactEditor(null));
  $("#aiContactsBtn").addEventListener("click", aiExtractContacts);
  renderContactRows();
}
function renderContactRows() {
  const q = ($("#contactSearch")?.value || "").trim().toLowerCase();
  const box = $("#contactList");
  if (!box) return;
  const list = state.contacts.filter(
    (p) => !q || p.name.toLowerCase().includes(q) || (p.role || "").toLowerCase().includes(q) || (p.desc || "").toLowerCase().includes(q)
  );
  box.innerHTML = `
    <button class="contact-row" id="meCard">
      <span class="avatar" style="background:#8d9db5">你</span>
      <span class="info"><strong>你</strong><small>我的名片（目前聊天的玩家資料）</small></span>
      <span class="chev" style="color:#c0b6b8;font-size:19px">›</span>
    </button>` +
    (list.length
      ? list.slice(0, 100).map((p) => `
        <div class="contact-row" data-id="${p.id}">
          <span class="avatar" style="background:${colorFor(p.name)}">${esc(p.name.slice(0, 1) || "?")}</span>
          <span class="info"><strong>${esc(p.name)}</strong>
          <small>${esc(p.role || p.desc || "")}</small></span>
          <button class="icon-btn" data-op="msg" aria-label="傳訊息">💬</button>
          <button class="icon-btn" data-op="edit" aria-label="編輯聯絡人">✎</button>
          <button class="icon-btn" data-op="del" aria-label="刪除聯絡人">🗑</button>
        </div>`).join("")
      : `<div class="empty" style="padding-top:8vh">
          <p class="empty-text">還沒有聯絡人。<br>開始劇本後按「AI 整理人物」，或手動新增。</p>
        </div>`);
  $("#meCard").addEventListener("click", openMeEditor);
  box.querySelectorAll(".contact-row[data-id]").forEach((row) => {
    row.addEventListener("click", (e) => {
      const id = row.dataset.id;
      const op = e.target.closest("[data-op]")?.dataset.op || "msg";
      const p = state.contacts.find((x) => x.id === id);
      if (op === "edit") openContactEditor(id);
      else if (op === "del") {
        if (confirm(`刪除聯絡人「${p.name}」？訊息模擬對話會保留。`)) {
          state.contacts = state.contacts.filter((x) => x.id !== id);
          save();
          renderContactRows();
        }
      } else {
        openThreadForContact(p);
      }
    });
  });
}
function openMeEditor() {
  const c = chat();
  openSheet("我的名片", `
    <p class="hint" style="margin-top:6px">這是目前聊天「${esc(c.title)}」的玩家資料，每回合會送給 AI。</p>
    <div class="field"><label>玩家資料</label>
      <textarea id="meProfile" class="text-input" style="min-height:200px" placeholder="姓名、身分、性格、外貌、背景…">${esc(c.playerProfile)}</textarea></div>
    <div class="row-btns">
      <button class="pill-btn rose" id="meSave">儲存</button>
      <button class="pill-btn ghost" id="meCancel">取消</button>
    </div>`);
  $("#meCancel").addEventListener("click", closeSheet);
  $("#meSave").addEventListener("click", () => {
    chat().playerProfile = $("#meProfile").value;
    save();
    closeSheet();
    toast("已儲存玩家資料");
  });
}
function openContactEditor(id) {
  const p = id ? state.contacts.find((x) => x.id === id) : { name: "", role: "", desc: "" };
  openSheet(id ? "編輯聯絡人" : "新增聯絡人", `
    <div class="field"><label>姓名</label>
      <input id="ctName" class="text-input" value="${esc(p.name)}"></div>
    <div class="field"><label>身分／關係</label>
      <input id="ctRole" class="text-input" value="${esc(p.role || "")}" placeholder="例如：隊友、經紀人、青梅竹馬"></div>
    <div class="field"><label>角色卡（性格、說話方式、備註）</label>
      <textarea id="ctDesc" class="text-input" placeholder="訊息模擬時 AI 會依這張卡扮演他">${esc(p.desc || "")}</textarea></div>
    <div class="row-btns">
      <button class="pill-btn rose" id="ctSave">儲存</button>
      <button class="pill-btn ghost" id="ctCancel">取消</button>
    </div>`);
  $("#ctCancel").addEventListener("click", closeSheet);
  $("#ctSave").addEventListener("click", () => {
    const name = $("#ctName").value.trim();
    if (!name) return toast("請填姓名");
    const data = { name, role: $("#ctRole").value.trim(), desc: $("#ctDesc").value.trim() };
    if (id) Object.assign(state.contacts.find((x) => x.id === id), data);
    else state.contacts.unshift({ id: uid(), ...data });
    save();
    closeSheet();
    if (currentView === "contacts") renderContactRows();
    toast("已儲存聯絡人");
  });
}
async function aiExtractContacts() {
  if (!requireApi()) return;
  const c = chat();
  const source =
    enabledScripts().map((s) => `【劇本：${s.title}】\n${s.content}`).join("\n\n") +
    (c.characterSetup ? "\n\n【角色設定】\n" + c.characterSetup : "") +
    "\n\n【最近對話】\n" +
    c.messages.slice(-30).map((m) => `${m.role === "user" ? "玩家" : "AI"}：${m.content}`).join("\n");
  toast("AI 整理人物中…");
  try {
    const text = await aiCall([
      { role: "system", content: "你只輸出 JSON，不要任何其他文字。" },
      { role: "user", content:
        "從以下劇本與對話中整理出登場人物（不含玩家本人），輸出 JSON 陣列，每項格式 {\"name\":\"姓名\",\"role\":\"身分或與玩家關係\",\"desc\":\"性格與說話方式，一兩句\"}。找不到人物就輸出 []。\n\n" + source },
    ], { maxTokens: 1500 });
    const arr = extractJson(text);
    if (!Array.isArray(arr)) throw new Error("格式不是陣列");
    let added = 0, updated = 0;
    arr.forEach((it) => {
      if (!it || !it.name) return;
      const exist = state.contacts.find((p) => p.name === String(it.name).trim());
      if (exist) {
        if (it.role) exist.role = String(it.role);
        if (it.desc) exist.desc = String(it.desc);
        updated++;
      } else {
        state.contacts.unshift({ id: uid(), name: String(it.name).trim(), role: String(it.role || ""), desc: String(it.desc || "") });
        added++;
      }
    });
    save();
    renderContactRows();
    toast(added || updated ? `整理完成：新增 ${added} 人、更新 ${updated} 人` : "沒有整理到人物，可以手動新增");
  } catch (err) {
    toast("AI 整理失敗：" + (err.message || "解析錯誤") + "。可以再試一次，或手動新增聯絡人");
  }
}

/* ---------- 日曆 ---------- */
function renderCalendar() {
  const y = calCursor.getFullYear(), mo = calCursor.getMonth();
  const firstDow = (new Date(y, mo, 1).getDay() + 6) % 7; // 週一開頭
  const daysInMonth = new Date(y, mo + 1, 0).getDate();
  const daysPrev = new Date(y, mo, 0).getDate();
  const today = todayStr();
  if (!calSelected) calSelected = today;
  const eventDates = new Set(state.events.map((e) => e.date));
  let cells = "";
  for (let i = 0; i < 42; i++) {
    const dayNum = i - firstDow + 1;
    let d, dim = false;
    if (dayNum < 1) { d = new Date(y, mo - 1, daysPrev + dayNum); dim = true; }
    else if (dayNum > daysInMonth) { d = new Date(y, mo + 1, dayNum - daysInMonth); dim = true; }
    else d = new Date(y, mo, dayNum);
    const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    cells += `<button class="cal-day ${dim ? "dim" : ""} ${ds === today ? "today" : ""} ${ds === calSelected ? "sel" : ""}" data-date="${ds}">
      ${d.getDate()}${eventDates.has(ds) ? `<span class="dot"></span>` : ""}</button>`;
    if (i >= 35 && dayNum >= daysInMonth && (i + 1) % 7 === 0) break;
  }
  const selEvents = state.events.filter((e) => e.date === calSelected);
  const selDate = new Date(calSelected + "T00:00:00");
  const weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
  $("#screen").innerHTML = `
    ${appHead("日曆", "", `<button class="pill-btn" id="aiEventsBtn">AI 擷取約定</button>`)}
    <div class="scroll">
      <div class="cal-card">
        <div class="cal-head">
          <h3>${mo + 1}月 <span style="color:var(--gray);font-size:15px">${y}年</span></h3>
          <button id="calPrev" aria-label="上個月">‹</button>
          <button id="calNext" aria-label="下個月">›</button>
        </div>
        <div class="cal-grid">
          ${["一", "二", "三", "四", "五", "六", "日"].map((d) => `<span class="dow">${d}</span>`).join("")}
          ${cells}
        </div>
      </div>
      <div class="big-title" style="font-size:21px;margin-top:26px">
        ${selDate.getMonth() + 1}月${selDate.getDate()}日 ${weekdays[selDate.getDay()]}
        ${calSelected === today ? `<span class="tag rose">今天</span>` : ""}
      </div>
      <div id="eventList">
        ${selEvents.length
          ? selEvents.slice(0, 50).map((e) => `
            <div class="event-row" data-id="${e.id}">
              <span class="avatar" style="width:40px;height:40px;font-size:15px;background:${colorFor(e.title)}">${esc(e.title.slice(0, 1) || "約")}</span>
              <span class="info"><strong>${esc(e.title)}</strong>${e.note ? `<small>${esc(e.note)}</small>` : ""}</span>
              <button class="icon-btn" data-op="del" aria-label="刪除事件">🗑</button>
            </div>`).join("")
          : `<div class="event-row"><span class="info" style="text-align:center;color:var(--gray);padding:14px 0">
              這天還沒有約定。主線裡約好的事，可以按右上「AI 擷取約定」記到這裡，也可以手動新增。
            </span></div>`}
      </div>
      <div class="row-btns"><button class="pill-btn rose" id="newEventBtn">＋ 新增事件</button></div>
    </div>`;
  bindHomeBtn();
  $("#calPrev").addEventListener("click", () => { calCursor.setMonth(calCursor.getMonth() - 1); renderCalendar(); });
  $("#calNext").addEventListener("click", () => { calCursor.setMonth(calCursor.getMonth() + 1); renderCalendar(); });
  document.querySelectorAll(".cal-day").forEach((b) =>
    b.addEventListener("click", () => { calSelected = b.dataset.date; renderCalendar(); })
  );
  $("#newEventBtn").addEventListener("click", openEventEditor);
  $("#aiEventsBtn").addEventListener("click", aiExtractEvents);
  document.querySelectorAll("#eventList .event-row[data-id]").forEach((row) => {
    row.querySelector("[data-op=del]").addEventListener("click", () => {
      state.events = state.events.filter((e) => e.id !== row.dataset.id);
      save();
      renderCalendar();
      toast("已刪除事件");
    });
  });
}
function openEventEditor() {
  openSheet("新增事件", `
    <div class="field"><label>日期</label>
      <input id="evDate" class="text-input" type="date" value="${esc(calSelected || todayStr())}"></div>
    <div class="field"><label>標題</label>
      <input id="evTitle" class="text-input" placeholder="例如：和阿澈去夜市"></div>
    <div class="field"><label>備註（時間、地點…）</label>
      <textarea id="evNote" class="text-input" style="min-height:90px"></textarea></div>
    <div class="row-btns">
      <button class="pill-btn rose" id="evSave">儲存</button>
      <button class="pill-btn ghost" id="evCancel">取消</button>
    </div>`);
  $("#evCancel").addEventListener("click", closeSheet);
  $("#evSave").addEventListener("click", () => {
    const title = $("#evTitle").value.trim();
    const date = $("#evDate").value;
    if (!title || !date) return toast("請填日期與標題");
    state.events.unshift({ id: uid(), date, title, note: $("#evNote").value.trim(), chatId: chat().id });
    calSelected = date;
    save();
    closeSheet();
    renderCalendar();
    toast("已新增事件");
  });
}
async function aiExtractEvents() {
  if (!requireApi()) return;
  const c = chat();
  if (!c.messages.length) return toast("主線還沒有對話可以擷取");
  toast("AI 擷取約定中…");
  try {
    const text = await aiCall([
      { role: "system", content: "你只輸出 JSON，不要任何其他文字。" },
      { role: "user", content:
        `今天是 ${todayStr()}。從以下對話中找出有明確日期的約定或行程，輸出 JSON 陣列，每項格式 {"date":"YYYY-MM-DD","title":"標題","note":"時間地點等備註"}。沒有明確日期的不要猜，找不到就輸出 []。\n\n` +
        c.messages.slice(-40).map((m) => `${m.role === "user" ? "玩家" : "AI"}：${m.content}`).join("\n") },
    ], { maxTokens: 1200 });
    const arr = extractJson(text);
    if (!Array.isArray(arr)) throw new Error("格式不是陣列");
    let added = 0;
    arr.forEach((it) => {
      if (!it || !it.date || !it.title) return;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(it.date))) return;
      if (state.events.some((e) => e.date === it.date && e.title === String(it.title))) return;
      state.events.unshift({ id: uid(), date: String(it.date), title: String(it.title), note: String(it.note || ""), chatId: c.id });
      added++;
    });
    save();
    renderCalendar();
    toast(added ? `已擷取 ${added} 個約定到日曆` : "沒有找到有明確日期的約定");
  } catch (err) {
    toast("AI 擷取失敗：" + (err.message || "解析錯誤") + "。可以手動新增事件");
  }
}

/* ---------- 圖庫 ---------- */
function renderGallery() {
  const c = chat();
  const photos = state.photos.filter((p) =>
    galleryTab === "all" ? true : galleryTab === "fav" ? p.fav : p.chatId === c.id
  );
  $("#screen").innerHTML = `
    ${appHead("圖庫", galleryTab === "chat" ? `目前聊天 · ${photos.length} 張` : `${photos.length} 張`, `
      <button class="pill-btn" id="uploadPhotoBtn">上傳</button>
      <input id="photoFile" type="file" accept="image/*" multiple hidden>`)}
    <div class="scroll">
      <div class="big-title">圖庫</div>
      <div class="segmented">
        <button class="seg ${galleryTab === "all" ? "active" : ""}" data-gtab="all">全部照片</button>
        <button class="seg ${galleryTab === "chat" ? "active" : ""}" data-gtab="chat">目前聊天</button>
        <button class="seg ${galleryTab === "fav" ? "active" : ""}" data-gtab="fav">已收藏</button>
      </div>
      ${photos.length
        ? `<div class="photo-grid">${photos.slice(0, 120).map((p) => `
            <button class="photo-cell" data-id="${p.id}">
              <img src="${p.dataUrl}" alt="${esc(p.name || "照片")}" loading="lazy">
              ${p.fav ? `<span class="fav">♥</span>` : ""}
            </button>`).join("")}</div>
           ${photos.length > 120 ? `<p class="hint center">僅顯示前 120 張（共 ${photos.length} 張）</p>` : ""}`
        : `<div class="empty">
            <div class="glyph">${ICONS.image}</div>
            <p class="empty-text">還沒有照片。按右上「上傳」加入圖片，<br>它們會只存在這支手機裡。</p>
          </div>`}
      <p class="hint">照片上傳時會壓縮（最長邊約 900px）後存在手機瀏覽器空間；備份檔包含照片，照片越多備份檔越大。</p>
    </div>`;
  bindHomeBtn();
  document.querySelectorAll("[data-gtab]").forEach((b) =>
    b.addEventListener("click", () => { galleryTab = b.dataset.gtab; renderGallery(); })
  );
  $("#uploadPhotoBtn").addEventListener("click", () => $("#photoFile").click());
  $("#photoFile").addEventListener("change", async (e) => {
    const files = [...e.target.files];
    let added = 0;
    for (const f of files) {
      try {
        const dataUrl = await compressImage(f, 900, 0.82);
        state.photos.unshift({ id: uid(), dataUrl, chatId: chat().id, fav: false, ts: Date.now(), name: f.name });
        added++;
      } catch (err) {
        toast(`「${f.name}」讀取失敗`);
      }
    }
    e.target.value = "";
    if (added) {
      if (save()) toast(`已加入 ${added} 張照片`);
      renderGallery();
    }
  });
  document.querySelectorAll(".photo-cell").forEach((cell) =>
    cell.addEventListener("click", () => openPhoto(cell.dataset.id))
  );
}
function compressImage(file, maxSide, quality) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("圖片讀取失敗")); };
    img.src = url;
  });
}
function openPhoto(id) {
  const p = state.photos.find((x) => x.id === id);
  if (!p) return;
  openSheet(p.name || "照片", `
    <img class="big-photo" src="${p.dataUrl}" alt="${esc(p.name || "照片")}">
    <p class="hint">${new Date(p.ts).toLocaleString("zh-TW")}</p>
    <div class="row-btns">
      <button class="pill-btn ${p.fav ? "rose" : "ghost"}" id="phFav">${p.fav ? "♥ 已收藏" : "♡ 收藏"}</button>
      <button class="pill-btn danger" id="phDel">刪除</button>
      <button class="pill-btn ghost" id="phClose">關閉</button>
    </div>`);
  $("#phClose").addEventListener("click", closeSheet);
  $("#phFav").addEventListener("click", () => {
    p.fav = !p.fav;
    save();
    openPhoto(id);
    if (currentView === "gallery") renderGallery();
  });
  $("#phDel").addEventListener("click", () => {
    if (!confirm("刪除這張照片？")) return;
    state.photos = state.photos.filter((x) => x.id !== id);
    save();
    closeSheet();
    renderGallery();
    toast("已刪除照片");
  });
}

/* ---------- 世界書 ---------- */
function renderWorldBooks() {
  $("#screen").innerHTML = `
    ${appHead("世界書", `${enabledWorldBooks().length} 本在用`, `
      <button class="pill-btn" id="newWorldBtn">＋ 新增</button>`)}
    <div class="scroll">
      <p class="hint">世界書是獨立於劇本的設定條目（世界觀、地名、勢力、規則…）。開啟的條目每回合都會併入送給 AI 的內容，套用到所有聊天。</p>
      <div class="card-list" id="worldList">
        ${state.worldBooks.length
          ? state.worldBooks.slice(0, 100).map((w) => `
            <div class="script-card" data-id="${w.id}">
              <div class="top"><h3>${esc(w.title)}</h3>${w.enabled ? `<span class="tag ok">使用中</span>` : ""}</div>
              <p class="desc">${esc(w.content)}</p>
              <p class="meta">${w.content.length} 字</p>
              <div class="row">
                <span style="flex:1;font-size:13px;color:var(--gray)">${w.enabled ? "每回合送給 AI" : "已關閉，不送出"}</span>
                <button class="switch ${w.enabled ? "on" : ""}" data-op="toggle" aria-label="是否啟用此世界書"></button>
                <button class="icon-btn" data-op="edit" aria-label="編輯世界書">✎</button>
                <button class="icon-btn" data-op="del" aria-label="刪除世界書">🗑</button>
              </div>
            </div>`).join("")
          : `<div class="empty"><div class="glyph">${ICONS.globe}</div>
              <p class="empty-text">還沒有世界書條目。<br>按右上「新增」建立第一本。</p></div>`}
      </div>
    </div>`;
  bindHomeBtn();
  $("#newWorldBtn").addEventListener("click", () => openWorldEditor(null));
  document.querySelectorAll("#worldList .script-card").forEach((card) => {
    card.addEventListener("click", (e) => {
      const id = card.dataset.id;
      const op = e.target.closest("[data-op]")?.dataset.op;
      const w = state.worldBooks.find((x) => x.id === id);
      if (op === "toggle") { w.enabled = !w.enabled; save(); renderWorldBooks(); }
      else if (op === "edit") openWorldEditor(id);
      else if (op === "del") {
        if (confirm(`刪除世界書「${w.title}」？`)) {
          state.worldBooks = state.worldBooks.filter((x) => x.id !== id);
          save();
          renderWorldBooks();
          toast("已刪除");
        }
      }
    });
  });
}
function openWorldEditor(id) {
  const w = id ? state.worldBooks.find((x) => x.id === id) : { title: "", content: "", enabled: true };
  openSheet(id ? "編輯世界書" : "新增世界書", `
    <div class="field"><label>標題</label>
      <input id="wbTitle" class="text-input" value="${esc(w.title)}" placeholder="例如：勢力與地名"></div>
    <div class="field"><label>內容</label>
      <textarea id="wbContent" class="text-input" style="min-height:240px" placeholder="世界觀、專有名詞、不可違背的規則…">${esc(w.content)}</textarea>
      <p class="note" id="wbCount"></p></div>
    <label class="check-row"><input type="checkbox" id="wbEnabled" ${w.enabled ? "checked" : ""}> 啟用（每回合送給 AI）</label>
    <div class="row-btns">
      <button class="pill-btn rose" id="wbSave">儲存</button>
      <button class="pill-btn ghost" id="wbCancel">取消</button>
    </div>`);
  const count = () => ($("#wbCount").textContent = `${$("#wbContent").value.length} 字`);
  $("#wbContent").addEventListener("input", count);
  count();
  $("#wbCancel").addEventListener("click", closeSheet);
  $("#wbSave").addEventListener("click", () => {
    const title = $("#wbTitle").value.trim() || "未命名世界書";
    const content = $("#wbContent").value;
    const enabled = $("#wbEnabled").checked;
    if (id) Object.assign(state.worldBooks.find((x) => x.id === id), { title, content, enabled, updatedAt: Date.now() });
    else state.worldBooks.unshift({ id: uid(), title, content, enabled, updatedAt: Date.now() });
    save();
    closeSheet();
    if (currentView === "worldbook") renderWorldBooks();
    toast("已儲存世界書");
  });
}

/* ---------- 訊息（劇情模擬，非真實帳號） ---------- */
function threadForContact(p) {
  let t = state.msgThreads.find((x) => x.contactId === p.id);
  if (!t) {
    t = { id: uid(), contactId: p.id, name: p.name, messages: [], unread: 0, updatedAt: Date.now() };
    state.msgThreads.unshift(t);
    save();
  }
  return t;
}
function openThreadForContact(p) {
  if (!state.settings.msgSimEnabled) {
    toast("訊息模擬目前關閉，可到「設定 → 訊息模擬」開啟");
    return;
  }
  const t = threadForContact(p);
  currentThreadId = t.id;
  openApp("thread");
}
function renderThreads() {
  const threads = [...state.msgThreads].sort((a, b) => b.updatedAt - a.updatedAt);
  $("#screen").innerHTML = `
    ${appHead("訊息", "劇情模擬")}
    <div class="scroll">
      <div class="sim-note">這是<b>劇情模擬</b>的訊息 App：對話由 AI 依劇本與角色卡生成，<b>不是</b> Kakao 或任何真實帳號，也不會傳到真人手機。</div>
      ${!state.settings.msgSimEnabled
        ? `<div class="empty"><p class="empty-text">訊息模擬目前關閉。<br>到「設定 → 訊息模擬」可以重新開啟。</p></div>`
        : threads.length
          ? threads.slice(0, 100).map((t) => {
              const last = t.messages[t.messages.length - 1];
              return `<button class="thread-row" data-id="${t.id}">
                <span class="avatar" style="background:${colorFor(t.name)}">${esc(t.name.slice(0, 1) || "?")}</span>
                <span class="info"><strong>${esc(t.name)}</strong>
                <small>${last ? esc(last.content) : "還沒有訊息，點我開始聊"}</small></span>
                ${t.unread ? `<span class="unread">${t.unread}</span>` : ""}
              </button>`;
            }).join("")
          : `<div class="empty"><div class="glyph">${ICONS.chat}</div>
              <p class="empty-text">還沒有對話。先到「聯絡人」新增角色<br>（或用 AI 整理人物），點他就能傳訊息。</p>
              <button class="pill-btn rose" id="goContactsBtn" style="padding:11px 24px">去聯絡人</button></div>`}
    </div>`;
  bindHomeBtn();
  document.querySelectorAll(".thread-row").forEach((row) =>
    row.addEventListener("click", () => { currentThreadId = row.dataset.id; openApp("thread"); })
  );
  const go = $("#goContactsBtn");
  if (go) go.addEventListener("click", () => openApp("contacts"));
}
function currentThread() {
  return state.msgThreads.find((t) => t.id === currentThreadId);
}
function renderThread() {
  const t = currentThread();
  if (!t) return openApp("messages");
  t.unread = 0;
  save();
  const contact = state.contacts.find((p) => p.id === t.contactId);
  $("#screen").innerHTML = `
    ${appHead(t.name, contact?.role || "劇情模擬對話", `
      <button class="pill-btn" id="proactiveBtn">讓他主動傳訊息</button>`)}
    <div class="scroll" id="threadScroll">
      <div class="sim-note">劇情模擬：${esc(t.name)} 的回覆由 AI 生成，不是真人帳號。</div>
      <div class="bubbles" id="bubbles">
        ${t.messages.length
          ? t.messages.slice(-200).map((m) => `
            <div class="bubble-row ${m.role === "me" ? "me" : "them"}">
              ${m.role === "them" ? `<span class="avatar" style="background:${colorFor(t.name)}">${esc(t.name.slice(0, 1))}</span>` : ""}
              <div class="bubble">${esc(m.content)}</div>
              <span class="bubble-time">${fmtTime(m.ts)}</span>
            </div>`).join("")
          : `<p class="hint center" style="margin-top:36px">傳第一則訊息，或按右上「讓他主動傳訊息」。</p>`}
      </div>
      <p class="hint center" id="threadStatus"></p>
    </div>
    <div class="composer">
      <textarea id="msgInput" rows="1" placeholder="傳訊息給 ${esc(t.name)}…"></textarea>
      <button id="msgSendBtn" class="send-btn" type="button" aria-label="送出">↑</button>
    </div>`;
  bindHomeBtn();
  const sc = $("#threadScroll");
  sc.scrollTop = sc.scrollHeight;
  const input = $("#msgInput");
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 120) + "px";
  });
  const send = () => {
    const text = input.value.trim();
    if (!text) return;
    t.messages.push({ role: "me", content: text, ts: Date.now() });
    t.updatedAt = Date.now();
    input.value = "";
    save();
    renderThread();
    generateThreadReply(t, false);
  };
  $("#msgSendBtn").addEventListener("click", send);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
  });
  $("#proactiveBtn").addEventListener("click", () => generateThreadReply(t, true));
}
async function generateThreadReply(t, proactive) {
  if (!requireApi()) return;
  const contact = state.contacts.find((p) => p.id === t.contactId);
  const status = $("#threadStatus");
  if (status && currentView === "thread") status.textContent = `${t.name} 正在輸入…`;
  const system =
    buildSystemPrompt() +
    `\n\n【訊息模擬】你現在扮演「${t.name}」${contact?.role ? `（${contact.role}）` : ""}，` +
    `正在用手機訊息 App 和玩家聊天。${contact?.desc ? "角色卡：" + contact.desc + "。" : ""}` +
    "請用符合角色性格的口語短訊息回覆，一次 1–3 句，不要寫旁白或舞台指示，不要跳出角色。" +
    (proactive ? "這次是你主動傳訊息給玩家，依目前劇情找個自然的開場。" : "");
  const history = t.messages.slice(-20).map((m) => ({
    role: m.role === "me" ? "user" : "assistant",
    content: m.content,
  }));
  if (proactive && (!history.length || history[history.length - 1].role === "assistant")) {
    history.push({ role: "user", content: "（系統提示：請主動傳一則訊息給玩家）" });
  }
  try {
    const text = await aiCall(
      [{ role: "system", content: system }, ...history],
      { maxTokens: 500 }
    );
    t.messages.push({ role: "them", content: text.trim(), ts: Date.now() });
    t.updatedAt = Date.now();
    const viewing = currentView === "thread" && currentThreadId === t.id;
    if (!viewing) {
      t.unread = (t.unread || 0) + 1;
      showBanner(`訊息 · ${t.name}`, text.trim(), () => { currentThreadId = t.id; openApp("thread"); });
      if (currentView === "home") renderHome();
    }
    save();
    if (viewing) renderThread();
  } catch (err) {
    toast("訊息生成失敗：" + (err.message || "連線問題"));
    if (currentView === "thread") renderThread();
  }
}

/* ---------- 設定 ---------- */
function setRow(icon, title, sub, val, action) {
  return `<button class="set-row" data-set="${action}">
    <span class="set-ico">${icon}</span>
    <span class="info"><strong>${esc(title)}</strong>${sub ? `<small>${esc(sub)}</small>` : ""}</span>
    ${val ? `<span class="val">${esc(val)}</span>` : ""}
    <span class="chev">›</span>
  </button>`;
}
function renderSettings() {
  const s = state.settings;
  $("#screen").innerHTML = `
    ${appHead("設定", "2.0 桌面版")}
    <div class="scroll">
      <p class="set-label">AI</p>
      <div class="set-group">
        ${setRow(ICONS.spark, "AI 介面", "OpenRouter key 與模型", state.apiKey ? (state.model || "未選模型") : "未設定", "api")}
        ${setRow(ICONS.globe, "世界書", "獨立設定條目", `${enabledWorldBooks().length} 本在用`, "worldbook")}
        ${setRow(ICONS.moon, "主線劇情", "自動總結與目前總結",
          s.summaryEnabled ? `每 ${s.summaryEvery} 回合總結` : "自動總結已關", "summary")}
        ${setRow(ICONS.chat, "訊息模擬", "劇情內的假訊息 App，非真實帳號", s.msgSimEnabled ? "開啟" : "關閉", "msgsim")}
      </div>
      <p class="set-label">顯示</p>
      <div class="set-group">
        ${setRow(ICONS.image, "桌布與劇情天氣", "桌面背景與小工具文字", s.wallpaper ? "自訂桌布" : "預設桌布", "wallpaper")}
      </div>
      <p class="set-label">語音與通知</p>
      <div class="set-group">
        ${setRow(ICONS.volume, "語音朗讀", "瀏覽器內建語音", s.voiceEnabled ? "開啟" : "關閉", "voice")}
        ${setRow(ICONS.bell, "App 內通知橫幅", "訊息生成時在 App 內跳出（關閉 App 後不推播）", s.bannerEnabled ? "開啟" : "關閉", "banner")}
      </div>
      <p class="set-label">資料</p>
      <div class="set-group">
        ${setRow(ICONS.spark, "生成參數", "溫度、回覆長度、帶入訊息數",
          `溫度 ${state.temperature}`, "params")}
        ${setRow(ICONS.layers, "備份與還原", "匯出／匯入全部資料（不含 API key）", "", "backup")}
        ${setRow(ICONS.phone, "加入主畫面", "安裝說明與資料存放位置", "", "about")}
      </div>
      <p class="version">版本 2.0 · 桌面版<br>資料只存在這支手機，請定期匯出備份</p>
    </div>`;
  bindHomeBtn();
  document.querySelectorAll("[data-set]").forEach((b) =>
    b.addEventListener("click", () => {
      const a = b.dataset.set;
      if (a === "worldbook") return openApp("worldbook");
      ({
        api: openApiSheet, summary: openSummarySettingsSheet, msgsim: openMsgSimSheet,
        wallpaper: openWallpaperSheet, voice: openVoiceSheet, banner: openBannerSheet,
        params: openParamsSheet, backup: openBackupSheet, about: openAboutSheet,
      })[a]();
    })
  );
}
function toggleSheet(title, note, get, set) {
  openSheet(title, `
    <p class="hint" style="margin-top:6px">${note}</p>
    <label class="check-row"><input type="checkbox" id="tgInput" ${get() ? "checked" : ""}> 開啟</label>
    <div class="row-btns"><button class="pill-btn rose" id="tgSave">儲存</button></div>`);
  $("#tgSave").addEventListener("click", () => {
    set($("#tgInput").checked);
    save();
    closeSheet();
    if (currentView === "settings") renderSettings();
    toast("已儲存");
  });
}
function openMsgSimSheet() {
  toggleSheet("訊息模擬",
    "開啟後，桌面「訊息」與聯絡人對話可用。內容由 AI 依劇本與角色卡生成，是劇情模擬，<strong>不是</strong>真實帳號、不會傳給真人；每次生成消耗 API 用量。App 關閉時不會在背景自己傳訊息。",
    () => state.settings.msgSimEnabled, (v) => (state.settings.msgSimEnabled = v));
}
function openBannerSheet() {
  toggleSheet("App 內通知橫幅",
    "開啟後，訊息在背景生成完成、而你不在該對話畫面時，App 內會跳出通知橫幅。App 完全關閉後無法推播，這是網頁 App 的限制。",
    () => state.settings.bannerEnabled, (v) => (state.settings.bannerEnabled = v));
}
function openVoiceSheet() {
  openSheet("語音朗讀", `
    <p class="hint" style="margin-top:6px">開啟後，主線的 AI 訊息會出現「朗讀」按鈕，用瀏覽器內建語音唸出，不另外收費；聲音與品質依裝置而定。</p>
    <label class="check-row"><input type="checkbox" id="voiceInput" ${state.settings.voiceEnabled ? "checked" : ""}> 開啟朗讀按鈕</label>
    <div class="row-btns">
      <button class="pill-btn rose" id="voiceSave">儲存</button>
      <button class="pill-btn ghost" id="voiceTest">試聽</button>
    </div>`);
  $("#voiceTest").addEventListener("click", () => speak("你好，這是語音朗讀試聽。"));
  $("#voiceSave").addEventListener("click", () => {
    state.settings.voiceEnabled = $("#voiceInput").checked;
    save();
    closeSheet();
    if (currentView === "settings") renderSettings();
    toast("已儲存");
  });
}
function openSummarySettingsSheet() {
  const s = state.settings;
  const c = chat();
  openSheet("主線劇情", `
    <label class="check-row"><input type="checkbox" id="sumEnabled" ${s.summaryEnabled ? "checked" : ""}> 自動總結</label>
    <div class="field"><label>每幾回合總結一次（一來一回算一回合）</label>
      <input id="sumEvery" class="text-input" type="number" min="1" max="200" step="1" value="${s.summaryEvery}">
      <p class="note">總結會多呼叫一次模型（消耗用量），存入目前聊天的劇情總結並併入之後的 prompt。失敗不會中斷聊天。</p></div>
    <div class="field"><label>目前聊天「${esc(c.title)}」的總結（${roundsOf(c)} 回合）</label>
      <div class="summary-box">${c.summary ? esc(c.summary) : "尚未有總結。"}</div></div>
    <div class="row-btns">
      <button class="pill-btn rose" id="sumSetSave">儲存</button>
      <button class="pill-btn ghost" id="sumManual">立即總結</button>
    </div>`);
  $("#sumSetSave").addEventListener("click", () => {
    s.summaryEnabled = $("#sumEnabled").checked;
    s.summaryEvery = Math.max(1, Number($("#sumEvery").value) || 30);
    save();
    closeSheet();
    if (currentView === "settings") renderSettings();
    toast("已儲存");
  });
  $("#sumManual").addEventListener("click", async (e) => {
    e.target.disabled = true;
    e.target.textContent = "總結中…";
    if (await summarizeChat(true)) openSummarySettingsSheet();
    else { e.target.disabled = false; e.target.textContent = "立即總結"; }
  });
}
function openWallpaperSheet() {
  const s = state.settings;
  openSheet("桌布與劇情天氣", `
    <div class="field"><label>劇情天氣文字（顯示在桌面時鐘小工具）</label>
      <input id="wpWeather" class="text-input" value="${esc(s.storyWeather)}" placeholder="例如：秋高氣爽 · 逆光水色">
      <p class="note">這是劇情文字，不是即時氣象；日期與時間則是真實的。</p></div>
    <div class="field"><label>桌面桌布</label>
      <p class="note">${s.wallpaper ? "目前使用你上傳的桌布（已壓縮存於手機）。" : "目前使用預設的月球感漸層桌布。"}</p>
      <div class="row-btns" style="margin-top:10px">
        <button class="pill-btn ghost" id="wpUploadBtn">上傳自己的圖片</button>
        ${s.wallpaper ? `<button class="pill-btn ghost" id="wpReset">還原預設桌布</button>` : ""}
        <input id="wpFile" type="file" accept="image/*" hidden>
      </div></div>
    <div class="row-btns"><button class="pill-btn rose" id="wpSave">儲存</button></div>`);
  $("#wpSave").addEventListener("click", () => {
    s.storyWeather = $("#wpWeather").value.trim();
    save();
    closeSheet();
    if (currentView === "home") renderHome();
    if (currentView === "settings") renderSettings();
    toast("已儲存");
  });
  $("#wpUploadBtn").addEventListener("click", () => $("#wpFile").click());
  $("#wpFile").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      s.wallpaper = await compressImage(f, 1080, 0.8);
      s.storyWeather = $("#wpWeather").value.trim();
      if (save()) toast("桌布已更新");
      closeSheet();
      if (currentView === "home") renderHome();
      if (currentView === "settings") renderSettings();
    } catch (err) {
      toast("圖片讀取失敗");
    }
    e.target.value = "";
  });
  const reset = $("#wpReset");
  if (reset) reset.addEventListener("click", () => {
    s.wallpaper = "";
    save();
    closeSheet();
    if (currentView === "home") renderHome();
    if (currentView === "settings") renderSettings();
    toast("已還原預設桌布");
  });
}

/* ---------- AI 介面 / 模型 / 參數 ---------- */
function openApiSheet() {
  openSheet("AI 介面", `
    <div class="field"><label>OpenRouter API key</label>
      <input id="apiKeyInput" class="text-input" type="password" autocomplete="off"
        value="${esc(state.apiKey)}" placeholder="sk-or-v1-…">
      <p class="note">只存在這支手機，不會上傳到任何地方（聊天時直接送往 OpenRouter）。請勿把 key 傳給任何人，也不要放進公開的 GitHub repo。</p></div>
    <div class="field"><label>預設模型</label>
      <input id="modelInput" class="text-input" value="${esc(state.model)}" placeholder="例如 anthropic/claude-sonnet-4.5">
      <p class="note">可手動輸入模型代號，或按下方按鈕從 OpenRouter 抓清單挑選。</p></div>
    <div class="field"><label>本聊天專用模型（留空＝用預設）</label>
      <input id="chatModelInput" class="text-input" value="${esc(chat().model)}" placeholder="只套用在「${esc(chat().title)}」"></div>
    <div class="row-btns">
      <button class="pill-btn rose" id="apiSave">儲存</button>
      <button class="pill-btn ghost" id="modelPick">挑選模型</button>
      <button class="pill-btn ghost" id="apiTest">測試連線</button>
    </div>
    <p class="note" id="apiTestResult" style="margin-top:16px"></p>`);
  const persist = () => {
    state.apiKey = $("#apiKeyInput").value.trim();
    state.model = $("#modelInput").value.trim();
    chat().model = $("#chatModelInput").value.trim();
    save();
  };
  $("#apiSave").addEventListener("click", () => {
    persist();
    closeSheet();
    if (currentView === "settings") renderSettings();
    toast("已儲存 AI 設定");
  });
  $("#modelPick").addEventListener("click", () => { persist(); openModelPicker(); });
  $("#apiTest").addEventListener("click", async () => {
    persist();
    const out = $("#apiTestResult");
    if (!state.apiKey) return (out.textContent = "請先填入 API key。");
    out.textContent = "測試中…";
    try {
      const res = await fetch(API_BASE + "/auth/key", {
        headers: { Authorization: "Bearer " + state.apiKey },
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const j = await res.json();
      const d = j.data || {};
      out.textContent =
        `連線成功。已用額度 US$${Number(d.usage || 0).toFixed(4)}` +
        (d.limit != null ? `，此 key 上限 US$${d.limit}` : "，此 key 未設上限") + "。";
    } catch (err) {
      out.textContent = "連線失敗：" + err.message + "（請確認 key 正確且網路正常）";
    }
  });
}
async function openModelPicker() {
  openSheet("挑選模型", `
    <div class="toolbar"><input id="modelSearch" class="search" type="search" placeholder="搜尋模型名稱或代號"></div>
    <p class="hint" id="modelHint">載入 OpenRouter 模型清單中…</p>
    <div class="list-rows" id="modelList"></div>`);
  try {
    if (!modelCache) {
      const res = await fetch(API_BASE + "/models");
      if (!res.ok) throw new Error("HTTP " + res.status);
      modelCache = (await res.json()).data || [];
    }
  } catch (err) {
    $("#modelHint").textContent = "模型清單載入失敗：" + err.message + "，可回上一頁手動輸入代號。";
    return;
  }
  const render = () => {
    const q = $("#modelSearch").value.trim().toLowerCase();
    const hits = modelCache
      .filter((m) => !q || m.id.toLowerCase().includes(q) || (m.name || "").toLowerCase().includes(q))
      .slice(0, 60);
    $("#modelHint").textContent = `共 ${modelCache.length} 個模型，顯示前 ${hits.length} 個；點選即設為預設模型。`;
    $("#modelList").innerHTML = hits.map((m) => {
      const p = m.pricing || {};
      const price = p.prompt != null
        ? `輸入 $${(Number(p.prompt) * 1e6).toFixed(2)}／輸出 $${(Number(p.completion || 0) * 1e6).toFixed(2)}（每百萬 tokens）`
        : "";
      return `<button class="list-row ${m.id === state.model ? "on" : ""}" data-model="${esc(m.id)}">
        <span class="info"><strong>${esc(m.name || m.id)}</strong>
        <small>${esc(m.id)}${m.context_length ? ` · 上下文 ${Math.round(m.context_length / 1000)}k` : ""}</small>
        <small>${esc(price)}</small></span></button>`;
    }).join("");
    $("#modelList").querySelectorAll("[data-model]").forEach((b) =>
      b.addEventListener("click", () => {
        state.model = b.dataset.model;
        save();
        closeSheet();
        if (currentView === "settings") renderSettings();
        toast("預設模型已設為 " + state.model);
      })
    );
  };
  $("#modelSearch").addEventListener("input", render);
  render();
}
function openParamsSheet() {
  openSheet("生成參數", `
    <div class="field"><label>溫度（創意程度）</label>
      <input id="pTemp" type="range" min="0" max="2" step="0.05" value="${state.temperature}">
      <div class="range-val" id="pTempVal">${state.temperature}</div>
      <p class="note">低＝穩定保守，高＝多變大膽。角色扮演常用 0.8–1.1。</p></div>
    <div class="field"><label>最長回覆（tokens）</label>
      <input id="pMax" class="text-input" type="number" min="100" max="32000" step="100" value="${state.maxTokens}"></div>
    <div class="field"><label>每次帶入最近幾則訊息</label>
      <input id="pCtx" class="text-input" type="number" min="2" max="200" step="2" value="${state.contextMessages}">
      <p class="note">劇本、世界書、規則、總結與玩家筆記每回合都會另外送出。帶入越多則越記得久，但費用也越高。</p></div>
    <div class="row-btns"><button class="pill-btn rose" id="pSave">儲存</button></div>`);
  $("#pTemp").addEventListener("input", (e) => ($("#pTempVal").textContent = e.target.value));
  $("#pSave").addEventListener("click", () => {
    state.temperature = Number($("#pTemp").value);
    state.maxTokens = Math.max(100, Number($("#pMax").value) || 1600);
    state.contextMessages = Math.max(2, Number($("#pCtx").value) || 40);
    save();
    closeSheet();
    if (currentView === "settings") renderSettings();
    toast("已儲存參數");
  });
}

/* ---------- 備份 / 說明 ---------- */
function openBackupSheet() {
  openSheet("備份與還原", `
    <p class="hint" style="margin-top:6px">備份包含劇本、聊天、玩家筆記、聯絡人、日曆、圖庫照片、世界書、訊息模擬與設定，<strong>不包含 API key</strong>。照片越多備份檔越大。換手機或清除瀏覽器資料前請先匯出。</p>
    <div class="row-btns">
      <button class="pill-btn rose" id="bkExport">匯出備份</button>
      <button class="pill-btn ghost" id="bkImportBtn">匯入備份</button>
      <input id="bkFile" type="file" accept=".json,application/json" hidden>
    </div>
    <div class="field" style="margin-top:34px"><label>清除全部資料</label>
      <p class="note">刪除這支手機上的所有劇本、聊天、筆記、照片與 API key，無法復原。</p>
      <div class="row-btns"><button class="pill-btn danger" id="bkWipe">全部清除</button></div></div>`);
  $("#bkExport").addEventListener("click", () => {
    const { apiKey, ...rest } = state;
    const blob = new Blob([JSON.stringify({ app: "ai-simulator", version: 2, ...rest }, null, 2)], {
      type: "application/json",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `ai-simulator-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast("備份已匯出");
  });
  $("#bkImportBtn").addEventListener("click", () => $("#bkFile").click());
  $("#bkFile").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      if (!j.chats || !j.scripts) throw new Error("格式不符");
      if (!confirm("匯入會取代目前全部資料（API key 保留），確定嗎？")) return;
      const keepKey = state.apiKey;
      state = migrate({ ...j, apiKey: keepKey });
      save();
      closeSheet();
      openApp("home");
      toast("備份已還原");
    } catch (err) {
      toast("匯入失敗：不是有效的備份檔");
    }
    e.target.value = "";
  });
  $("#bkWipe").addEventListener("click", () => {
    if (!confirm("確定清除全部資料？此動作無法復原。")) return;
    localStorage.removeItem(LS_KEY);
    state = defaultState();
    save();
    closeSheet();
    openApp("home");
    toast("已全部清除");
  });
}
function openAboutSheet() {
  openSheet("使用說明", `
    <div class="about">
      <p><strong>加入手機桌面</strong><br>
      用 Safari 開啟這個 App 的網址 → 分享按鈕 →「加入主畫面」。之後從桌面圖示開啟，就是全螢幕 App，裡面是一支假手機桌面。</p>
      <p><strong>資料存在哪裡</strong><br>
      API key、劇本、聊天、筆記、照片都只存在這支手機。聊天時手機直接連 OpenRouter，不經過其他伺服器。更新程式到同一個網址時，舊資料會保留。</p>
      <p><strong>AI 會讀到什麼</strong><br>
      每回合送出：全域文風＋本聊天規則＋已勾選劇本＋啟用的世界書＋玩家資料／角色設定＋劇情總結＋玩家筆記＋最近訊息。內容越長費用越高。</p>
      <p><strong>模擬功能的界線</strong><br>
      「訊息」是劇情模擬，不是真實帳號，不會傳給真人；App 關閉時不會在背景自己傳訊息，也無法像原生 App 那樣推播。桌面時鐘是真實時間，劇情天氣是可編輯的劇情文字。</p>
      <p><strong>備份提醒</strong><br>
      手機空間不足或清除 Safari 資料時，紀錄可能消失。請到「工具 → 備份」定期匯出（不含 API key）。</p>
    </div>`);
}

/* ---------- 啟動 ---------- */
save();
openApp("home");
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  navigator.serviceWorker.register("service-worker.js").catch(() => {});
}
