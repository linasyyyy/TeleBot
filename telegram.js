import fs from "fs";
import { Telegraf, Markup } from "telegraf";
import pg from "pg";
import { NL } from "./utils.js";

const { Pool } = pg;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

const DEFAULT_ADMINS = ["7268897584", "413778891", "8780849175", "1087968824"];
const adminIds = new Set([
  ...DEFAULT_ADMINS,
  ...(process.env.TELEGRAM_ADMIN_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
]);

const LOG_CHAT_ID = "-1005677181452";
const CLAIM_CHAT_ID = LOG_CHAT_ID;
const REPORT_CHAT_ID = LOG_CHAT_ID;

const LOG_TOPICS = {
  giveaway: 3,
  claim: 4,
  report: 5,
  suggestion: 7,
  register: 80,
  submission: 81,
};

const DISCORD_WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL || "";
const DISCORD_ROLE_ID = (process.env.DISCORD_ROLE_ID || "1560182394651148289").trim();
const SOURCE_CHANNEL = "bmplato";
const MIRROR_INTERVAL_MS = 5 * 60 * 1000; // 5 minit
const LAST_POST_FILE = "./last_post_id.txt";
const BANNED_GWY_FILE = "./banned_gwy.json";

let registrationOpen = false; // Default: TUTUP (guna /regopen untuk buka)
let claimOpen = true;         // Default: BUKA (guna /claimclose untuk tutup, /claimopen untuk buka)

let lastMirroredPostId = 0;
try {
  if (fs.existsSync(LAST_POST_FILE)) {
    lastMirroredPostId = parseInt(fs.readFileSync(LAST_POST_FILE, "utf8").trim(), 10) || 0;
  }
} catch {}

function saveLastPostId(id) {
  lastMirroredPostId = id;
  try { fs.writeFileSync(LAST_POST_FILE, String(id), "utf8"); } catch {}
}

// ================= SENARAI BAN GIVEAWAY =================
const bannedGwyIds = new Set();
try {
  if (fs.existsSync(BANNED_GWY_FILE)) {
    const arr = JSON.parse(fs.readFileSync(BANNED_GWY_FILE, "utf8"));
    if (Array.isArray(arr)) arr.forEach((x) => bannedGwyIds.add(String(x).toLowerCase()));
  }
} catch {}

function saveBannedGwy() {
  try { fs.writeFileSync(BANNED_GWY_FILE, JSON.stringify([...bannedGwyIds], null, 2), "utf8"); } catch {}
}

const isBannedFromGiveaway = (val) => bannedGwyIds.has(String(val || "").trim().toLowerCase());

const GOOGLE_KEY_PATH = "./google-key.json";
const GOOGLE_SHEET_ID = process.env.GOOGLE_SHEET_ID || "1-f-UIvEGJPLGK1y1HM7qUWfCJL0hPdkmwWX1SdT7IW4";
const SHEET_TABS = {
  giveaway: process.env.GOOGLE_SHEET_TAB || "Giveaway",
  register: "Register",
  submission: "Submissions",
  report: "Reports",
  suggestion: "Suggestions",
};

const THEME = {
  divider: "┄┄┄┄┄┄┄┄┄┄┄┄┄┄",
  alert: "🚨"
};

const MESSAGES = {
  helpText: [
    `🎀 𝙷𝚎𝚕𝚙`,
    THEME.divider,
    `• Giveaway Claim — <code>/claim [Plato Friend Link] [List Item]</code>`,
    `• Registration — <code>/register [Plato ID]</code>`,
    `• Event — <code>/submit [Answer/Picture]</code>`,
    `• Report Bug/Player — <code>/report [Report Info]</code>`,
    `• Suggestions — <code>/suggest [Suggestion List]</code>`,
  ].join(NL),

  enterPlatoId: (prize) =>
    `🎮 Sila hantar ID Plato anda untuk sertai giveaway <b>${prize}</b> / Please send Plato ID here ✧`,

  giveawayStatus: (prize, winnersCount, timeStr, entriesCount, ended) => {
    const statusLine = ended ? `⏳ Status    : Tamat` : `⏳ Time Left : ${timeStr}`;
    const lines = [
      `🎁 𝙶𝚒𝚟𝚎𝚊𝚠𝚊𝚢 🎁${ended ? " (Tamat)" : ""}`,
      THEME.divider,
      `✨ Prize      : ${prize}`,
      `🏆 Winners   : ${winnersCount}`,
      statusLine,
      `👥 Entries   : ${entriesCount}`,
      THEME.divider,
      ended ? "" : `<i>Tekan butang di bawah untuk join ♡</i>`
    ];
    return lines.filter(Boolean).join(NL);
  },

  giveawayWinners: (prize, winnerLines) => [
    `🥂 𝙲𝚘𝚗𝚐𝚛𝚊𝚝𝚞𝚕𝚊𝚝𝚒𝚘𝚗𝚜 🎉`,
    THEME.divider,
    winnerLines,
    `🎁 Prize : ${prize}`,
    THEME.divider,
    `📌 Cara claim:`,
    `DM @PlatoMyBot`,
    `<code>/claim [Link Friend Plato] [Item List]</code>`,
  ].join(NL),

  registrationSuccess: (platoId, prize) => [
    `✅ 𝙿𝚎𝚗𝚍𝚊𝚏𝚝𝚊𝚛𝚊𝚗 𝙳𝚒𝚜𝚊𝚑𝚔𝚊𝚗`,
    `🎮 ID Plato : <code>${platoId}</code>`,
    `🎁 Prize    : ${prize}`,
  ].join(NL),

  claimRequest: (userId, userName, platoId, platoLink, item, giveawayTitle, statusText = "Menunggu Admin", rejectNote = "") => {
    const lines = [
      `🛍️ 𝙲𝚕𝚊𝚒𝚖 · ${giveawayTitle}`,
      THEME.divider,
      `👤 Pemain : <a href="tg://user?id=${userId}">${userName}</a> (<code>${platoId}</code>)`,
      `🔗 Link   : ${platoLink}`,
      `📦 Item   : <b>${item}</b>`,
      `⏳ Status : ${statusText}`,
    ];
    if (rejectNote) lines.push(`💬 Nota   : ${rejectNote}`);
    return lines.join(NL);
  },

  claimSubmitted: (userId, userName, item) =>
    `⏳ <a href="tg://user?id=${userId}">${userName}</a>, claim anda untuk <b>${item}</b> sedang diproses!`,

  claimApprovedUser: (userId, userName, item) =>
    `✅ Tahniah <a href="tg://user?id=${userId}">${userName}</a>! Claim untuk <b>${item}</b> telah diterima.`,

  claimRejectedUser: (userId, userName, item, reason) =>
    reason
      ? `❎ Maaf <a href="tg://user?id=${userId}">${userName}</a>, claim untuk <b>${item}</b> tidak diterima.${NL}💬 Sebab : ${reason}`
      : `❎ Maaf <a href="tg://user?id=${userId}">${userName}</a>, claim untuk <b>${item}</b> tidak diterima. Sila hubungi admin.`
};

const isTgAdmin = (ctx) => adminIds.has(String(ctx.from?.id));
const esc = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const mention = (id, name) => `<a href="tg://user?id=${id}">${esc(name)}</a>`;

function getTodayMY() {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kuala_Lumpur",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date());
}

function formatTimeLeft(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hrs = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (days > 0) return `${days}h ${hrs}j ${mins}m`;
  if (hrs > 0) return `${hrs}j ${mins}m`;
  if (mins > 0) return `${mins}m`;
  return `${secs}s`;
}

function pickRandom(arr, n) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, n);
}

// ================= MIRROR @bmplato → DISCORD (COMPONENTS V2) =================
function decodeHtml(str) {
  return str
    .replace(/<br\s*\/?>/gi, NL)
    .replace(/<\/p>/gi, NL)
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();
}

async function checkAndMirrorChannel() {
  if (!DISCORD_WEBHOOK_URL) {
    console.log("⚠️ DISCORD_WEBHOOK_URL tiada dalam Variables Wispbyte!");
    return;
  }
  try {
    const res = await fetch(`https://t.me/s/${SOURCE_CHANNEL}`, {
      headers: { "User-Agent": "Mozilla/5.0" },
    });
    if (!res.ok) return;
    const html = await res.text();
    const blocks = html.split('<div class="tgme_widget_message_wrap');
    const posts = [];

    for (const block of blocks.slice(1)) {
      if (block.includes("service_message")) continue;

      const idMatch = block.match(new RegExp(`data-post="${SOURCE_CHANNEL}/(\\d+)"`, "i"));
      if (!idMatch) continue;
      const id = parseInt(idMatch[1], 10);

      const textMatch = block.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
      const text = textMatch ? decodeHtml(textMatch[1]) : "";
      if (/^pinned\s+(a\s+|«|")/i.test(text)) continue;

      const imgMatch = block.match(/tgme_widget_message_photo_wrap[\s\S]*?background-image:url\('([^']+)'\)/i);
      const imageUrl = imgMatch ? imgMatch[1] : null;

      if (text || imageUrl) posts.push({ id, text, imageUrl, url: `https://t.me/${SOURCE_CHANNEL}/${id}` });
    }

    posts.sort((a, b) => a.id - b.id);
    if (posts.length === 0) return;

    if (lastMirroredPostId === 0) {
      const prevId = posts.length >= 2 ? posts[posts.length - 2].id : 0;
      saveLastPostId(prevId);
      console.log(`📡 Memantau @${SOURCE_CHANNEL} setiap 5 minit (ambil 1 post terakhir)`);
    }

    const webhookUrl = DISCORD_WEBHOOK_URL.includes("?")
      ? `${DISCORD_WEBHOOK_URL}&with_components=true`
      : `${DISCORD_WEBHOOK_URL}?with_components=true`;

    for (const p of posts.filter((x) => x.id > lastMirroredPostId)) {
      const containerItems = [];
      if (p.text) containerItems.push({ type: 10, content: p.text.slice(0, 3800) });
      if (p.imageUrl) containerItems.push({ type: 12, items: [{ media: { url: p.imageUrl } }] });
      if (containerItems.length === 0) continue;

      const topComponents = [];
      if (DISCORD_ROLE_ID) topComponents.push({ type: 10, content: `<@&${DISCORD_ROLE_ID}>` });
      topComponents.push({ type: 17, components: containerItems });
      topComponents.push({
        type: 1,
        components: [{
          type: 2,
          style: 5,
          label: "Telegram Channel",
          emoji: { id: "1582725542355017750", name: "telegram" },
          url: p.url,
        }],
      });

      const dcRes = await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          flags: 32768,
          components: topComponents,
          allowed_mentions: DISCORD_ROLE_ID ? { roles: [DISCORD_ROLE_ID] } : { parse: [] },
        }),
      });

      if (!dcRes.ok) {
        console.error("Ralat Discord Webhook:", dcRes.status, await dcRes.text());
      } else {
        saveLastPostId(p.id);
        console.log(`✅ Post #${p.id} berjaya dihantar ke Discord!`);
      }
    }
  } catch (err) {
    console.error(`Ralat mirror @${SOURCE_CHANNEL}:`, err.message);
  }
}

// ================= GOOGLE SHEETS API =================
async function getGoogleToken() {
  if (!GOOGLE_SHEET_ID) return null;
  try {
    const { GoogleAuth } = await import("google-auth-library");
    const options = { scopes: ["https://www.googleapis.com/auth/spreadsheets"] };

    if (process.env.GOOGLE_KEY_JSON) {
      const creds = JSON.parse(process.env.GOOGLE_KEY_JSON);
      if (creds.private_key) {
        creds.private_key = creds.private_key.split(String.fromCharCode(92) + "n").join(NL);
      }
      options.credentials = creds;
    } else if (fs.existsSync(GOOGLE_KEY_PATH)) {
      options.keyFile = GOOGLE_KEY_PATH;
    } else {
      return null;
    }

    const auth = new GoogleAuth(options);
    const client = await auth.getClient();
    const tokenRes = await client.getAccessToken();
    return tokenRes?.token || null;
  } catch (err) {
    console.error("Ralat Google Auth:", err.message);
    return null;
  }
}

async function sheetGetValues(token, range) {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${GOOGLE_SHEET_ID}/values/${encodeURIComponent(range)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Sheets GET ${res.status}`);
  const data = await res.json();
  return data.values || [];
}

async function sheetPutValues(token, range, values) {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${GOOGLE_SHEET_ID}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`;
  const res = await fetch(url, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ values }),
  });
  if (!res.ok) throw new Error(`Sheets PUT ${res.status}`);
}

async function sheetAppendRow(tab, endCol, rowValues) {
  const token = await getGoogleToken();
  if (!token) return null;
  try {
    const rows = await sheetGetValues(token, `${tab}!C4:C500`);
    let targetRow = rows.length + 4;
    for (let i = 0; i < rows.length; i++) {
      if (!rows[i] || !rows[i][0]) { targetRow = i + 4; break; }
    }
    await sheetPutValues(token, `${tab}!B${targetRow}:${endCol}${targetRow}`, [rowValues]);
    return targetRow;
  } catch (err) {
    console.error(`Gagal rekod ke tab ${tab}:`, err.message);
    return null;
  }
}

async function sheetUpdateStatus(tab, row, startCol, endCol, status, adminName) {
  if (!row) return;
  const token = await getGoogleToken();
  if (!token) return;
  try {
    await sheetPutValues(token, `${tab}!${startCol}${row}:${endCol}${row}`, [[status, adminName || "Admin"]]);
  } catch (err) {
    console.error(`Gagal kemas kini status di tab ${tab}:`, err.message);
  }
}

async function sheetAddWinner({ platoId, teleId, itemWin }) {
  return sheetAppendRow(SHEET_TABS.giveaway, "G", [
    getTodayMY(), platoId || "-", String(teleId || "-"), itemWin || "-", false, "-"
  ]);
}

async function sheetMarkClaimed({ platoId, teleId, itemWin, approvedBy }) {
  const token = await getGoogleToken();
  if (!token) return;
  try {
    const rows = await sheetGetValues(token, `${SHEET_TABS.giveaway}!B4:G500`);
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i] || [];
      const rowPlato = String(r[1] || "").toLowerCase();
      const rowTele = String(r[2] || "");
      const isClaimed = String(r[4] || "").toUpperCase() === "TRUE";
      if (!isClaimed && ((teleId && rowTele === String(teleId)) || (platoId && rowPlato === String(platoId).toLowerCase()))) {
        await sheetPutValues(token, `${SHEET_TABS.giveaway}!F${i + 4}:G${i + 4}`, [[true, approvedBy || "Admin"]]);
        return;
      }
    }
    await sheetAppendRow(SHEET_TABS.giveaway, "G", [
      getTodayMY(), platoId || "-", String(teleId || "-"), itemWin || "-", true, approvedBy || "Admin"
    ]);
  } catch (err) {
    console.error("Gagal kemas kini claim di Google Sheets:", err.message);
  }
}

async function updateUserBalance(platoId, itemString) {
  if (!process.env.DATABASE_URL) return { success: false, reason: "Tiada sambungan database" };
  const match = itemString.trim().match(/^(\d+)\s+(coins|pips|points|sponsor points|points sponsor)/i);
  if (!match) return { success: false, reason: "Bukan mata wang sistem (Manual)" };

  const amount = parseInt(match[1], 10);
  let currencyField = match[2].toLowerCase();
  if (currencyField === "coins") currencyField = "coins";
  else if (currencyField === "pips") currencyField = "pips";
  else if (currencyField.includes("sponsor")) currencyField = "sponsor_points";
  else currencyField = "points";

  try {
    const res = await pool.query(
      `UPDATE users SET ${currencyField} = ${currencyField} + $1 WHERE plato_id = $2 RETURNING ${currencyField};`,
      [amount, platoId]
    );
    if (res.rowCount === 0) return { success: false, reason: "ID Plato tiada di database" };
    return { success: true, newBalance: res.rows[0][currencyField], field: currencyField, amount };
  } catch (err) {
    console.error("Ralat database update:", err);
    return { success: false, reason: "Ralat sistem database" };
  }
}

export function startTelegramBot() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.log("ℹ️ TELEGRAM_BOT_TOKEN tiada, bot Telegram tidak dimulakan.");
    return;
  }

  const bot = new Telegraf(token);
  const giveaways = new Map();
  const claims = new Map();
  const reports = new Map();
  const reportByLogMsgId = new Map();
  const suggestions = new Map();
  const userRegistrationState = new Map();
  const userPlatoIds = new Map();
  const recentWins = new Map();
  const pendingRejects = new Map();

  bot.catch((err) => console.error("Ralat Bot Telegram:", err));

  bot.start((ctx) => {
    const startPayload = ctx.startPayload;
    if (startPayload && startPayload.startsWith("join_gwy_")) {
      if (isBannedFromGiveaway(ctx.from.id)) {
        return ctx.reply("❌ Maaf, anda tidak dibenarkan menyertai giveaway ini.");
      }
      const gwyId = startPayload.replace("join_gwy_", "");
      const game = giveaways.get(parseInt(gwyId, 10));
      if (!game || game.ended) return ctx.reply("❌ Maaf, giveaway ini telah tamat atau tidak ditemui.");
      if (game.participants.has(ctx.from.id)) {
        const existing = game.participants.get(ctx.from.id);
        return ctx.reply(
          [`⚠️ Anda sudah menyertai giveaway ini!/ You already join this giveaway!`, `🎮 Plato ID : <code>${esc(existing.platoId)}</code>`].join(NL),
          { parse_mode: "HTML" }
        );
      }
      userRegistrationState.set(ctx.from.id, parseInt(gwyId, 10));
      return ctx.reply(MESSAGES.enterPlatoId(esc(game.prize)), { parse_mode: "HTML" });
    }
    return ctx.reply(MESSAGES.helpText, { parse_mode: "HTML" });
  });

  bot.help((ctx) => ctx.reply(MESSAGES.helpText, { parse_mode: "HTML" }));

  // ================= COMMAND RAHSIA ADMIN (TIADA DI MENU) =================
  bot.command("chatid", (ctx) => {
    if (!isTgAdmin(ctx)) return;
    const threadId = ctx.message?.message_thread_id;
    const extraInfo = threadId ? `${NL}🧵 Topic ID: <code>${threadId}</code>` : "";
    return ctx.reply(`🆔 Chat ID: <code>${ctx.chat.id}</code>${extraInfo}`, { parse_mode: "HTML" });
  });

  bot.command("gwban", (ctx) => {
    if (!isTgAdmin(ctx)) return;
    const target = ctx.message.text.replace(/^\/gwban(?:@\w+)?\s*/i, "").trim();
    if (!target) return ctx.reply("💡 Contoh: <code>/gwban PlatoID_atau_TeleID</code>", { parse_mode: "HTML" });
    bannedGwyIds.add(target.toLowerCase());
    saveBannedGwy();
    return ctx.reply(`🚫 <code>${esc(target)}</code> telah disekat daripada menyertai giveaway.`, { parse_mode: "HTML" });
  });

  bot.command("gwunban", (ctx) => {
    if (!isTgAdmin(ctx)) return;
    const target = ctx.message.text.replace(/^\/gwunban(?:@\w+)?\s*/i, "").trim();
    if (!target) return ctx.reply("💡 Contoh: <code>/gwunban PlatoID_atau_TeleID</code>", { parse_mode: "HTML" });
    if (!bannedGwyIds.delete(target.toLowerCase())) {
      return ctx.reply(`⚠️ <code>${esc(target)}</code> tiada dalam senarai ban.`, { parse_mode: "HTML" });
    }
    saveBannedGwy();
    return ctx.reply(`✅ Sekatan untuk <code>${esc(target)}</code> telah dibuka semula.`, { parse_mode: "HTML" });
  });

  bot.command("gwbanlist", (ctx) => {
    if (!isTgAdmin(ctx)) return;
    if (bannedGwyIds.size === 0) return ctx.reply("✅ Tiada ID yang disekat buat masa ini.");
    const list = [...bannedGwyIds].map((id, i) => `${i + 1}. <code>${esc(id)}</code>`).join(NL);
    return ctx.reply([`🚫 𝚂𝚎𝚗𝚊𝚛𝚊𝚒 𝙱𝚊𝚗 𝙶𝚒𝚟𝚎𝚊𝚠𝚊𝚢`, THEME.divider, list].join(NL), { parse_mode: "HTML" });
  });

  bot.command("regopen", (ctx) => {
    if (!isTgAdmin(ctx)) return;
    registrationOpen = true;
    return ctx.reply("🔓 Pendaftaran event (<code>/register</code>) kini <b>DIBUKA</b>.", { parse_mode: "HTML" });
  });

  bot.command("regclose", (ctx) => {
    if (!isTgAdmin(ctx)) return;
    registrationOpen = false;
    return ctx.reply("🔒 Pendaftaran event (<code>/register</code>) kini <b>DITUTUP</b>.", { parse_mode: "HTML" });
  });

  bot.command("claimopen", (ctx) => {
    if (!isTgAdmin(ctx)) return;
    claimOpen = true;
    return ctx.reply("🔓 Tuntutan hadiah (<code>/claim</code>) kini <b>DIBUKA</b>.", { parse_mode: "HTML" });
  });

  bot.command("claimclose", (ctx) => {
    if (!isTgAdmin(ctx)) return;
    claimOpen = false;
    return ctx.reply("🔒 Tuntutan hadiah (<code>/claim</code>) kini <b>DITUTUP</b>.", { parse_mode: "HTML" });
  });

  async function startRejectPrompt(ctx, type, id, logChatId, logMsgId, threadId, hasMedia = false) {
    const adminName = ctx.from.first_name || ctx.from.username || "Admin";
    await ctx.answerCbQuery("💬 Taip sebab penolakan di chat log.");
    const prompt = await bot.telegram
      .sendMessage(
        logChatId,
        `💬 <b>${esc(adminName)}</b>, sila <b>Reply</b> mesej ini dengan sebab penolakan untuk dihantar kepada pemain.${NL}<i>(Taip <code>-</code> jika tiada sebab, atau <code>/batal</code> untuk batal)</i>`,
        { parse_mode: "HTML", message_thread_id: threadId, reply_markup: { force_reply: true, selective: true } }
      )
      .catch(() => null);
    if (!prompt) return;
    const job = { type, id, adminId: ctx.from.id, adminName, logChatId, logMsgId, threadId, hasMedia, promptMsgId: prompt.message_id };
    pendingRejects.set(String(prompt.message_id), job);
    pendingRejects.set(`user:${ctx.from.id}:${threadId || 0}`, job);
  }

  // ================= REGISTER (TOPIC 80 + TAB Register) =================
  async function handleRegister(ctx, rawText, media = null) {
    if (!registrationOpen) {
      return ctx.reply(`🔒 Maaf, pendaftaran event sedang ditutup buat masa ini.`, {
        parse_mode: "HTML", reply_to_message_id: ctx.message.message_id
      });
    }

    const body = rawText.replace(/^\/register(?:@\w+)?\s*/i, "").trim();
    if (!body) {
      return ctx.reply(
        [`❌ Format salah! Sila sertakan ID & Link Plato (gambar adalah optional).`, `💡 Contoh: <code>/register lyn &amp; fyy https://platoapp.com/link/aaa</code>`].join(NL),
        { parse_mode: "HTML", reply_to_message_id: ctx.message.message_id }
      );
    }

    const links = body.match(/https?:\/\/\S+/gi) || [];
    const playersText = body.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim() || "-";
    const userName = ctx.from.first_name || ctx.from.username || String(ctx.from.id);

    const lines = [
      `🪪 𝙿𝚎𝚗𝚍𝚊𝚏𝚝𝚊𝚛𝚊𝚗 𝙿𝚎𝚖𝚊𝚒𝚗`,
      THEME.divider,
      `👤 Pengirim : ${mention(ctx.from.id, userName)}`,
      `📋 Pemain   : ${esc(playersText)}`,
    ];
    if (links.length > 0) {
      lines.push(`🔗 Link     :`);
      links.forEach((l) => lines.push(`• ${esc(l)}`));
    }

    const sent = media?.type === "photo"
      ? await bot.telegram.sendPhoto(LOG_CHAT_ID, media.fileId, { caption: lines.join(NL), parse_mode: "HTML", message_thread_id: LOG_TOPICS.register }).catch((err) => { console.error("Gagal hantar register log:", err); return null; })
      : await bot.telegram.sendMessage(LOG_CHAT_ID, lines.join(NL), { parse_mode: "HTML", disable_web_page_preview: true, message_thread_id: LOG_TOPICS.register }).catch((err) => { console.error("Gagal hantar register log:", err); return null; });
    if (!sent) return ctx.reply("❌ Gagal menghantar pendaftaran ke Log Channel.");

    sheetAppendRow(SHEET_TABS.register, "E", [getTodayMY(), userName, playersText, links.join(NL) || "-"]);

    return ctx.reply(`✅ Terima kasih ${mention(ctx.from.id, userName)}! Pendaftaran anda telah direkodkan.`, {
      parse_mode: "HTML", reply_to_message_id: ctx.message.message_id
    });
  }
  bot.command("register", (ctx) => handleRegister(ctx, ctx.message.text, null));

  // ================= SUBMISSION (TOPIC 81 + TAB Submissions) =================
  async function handleSubmission(ctx, rawText, media = null) {
    const answerText = rawText.replace(/^\/submit(?:@\w+)?\s*/i, "").trim().slice(0, 1000);
    if (!answerText && !media) {
      return ctx.reply(
        [`❌ Format salah! Sila sertakan jawapan atau gambar penyertaan.`, `💡 Contoh: <code>/submit Jawapan anda</code> (gambar adalah optional)`].join(NL),
        { parse_mode: "HTML", reply_to_message_id: ctx.message.message_id }
      );
    }

    const userName = ctx.from.first_name || ctx.from.username || String(ctx.from.id);
    const senderPlatoId = userPlatoIds.get(ctx.from.id) || "-";
    const text = [
      `💌 𝙿𝚎𝚗𝚢𝚎𝚛𝚝𝚊𝚊𝚗 𝙴𝚟𝚎𝚗𝚝`,
      THEME.divider,
      `👤 Pemain  : ${mention(ctx.from.id, userName)} (<code>${esc(senderPlatoId)}</code>)`,
      `📝 Jawapan : ${esc(answerText || "(Lampiran gambar)")}`,
    ].join(NL);

    const sent = media?.type === "photo"
      ? await bot.telegram.sendPhoto(LOG_CHAT_ID, media.fileId, { caption: text, parse_mode: "HTML", message_thread_id: LOG_TOPICS.submission }).catch(() => null)
      : await bot.telegram.sendMessage(LOG_CHAT_ID, text, { parse_mode: "HTML", message_thread_id: LOG_TOPICS.submission }).catch(() => null);

    if (!sent) return ctx.reply("❌ Gagal menghantar penyertaan ke Log Channel.");

    sheetAppendRow(SHEET_TABS.submission, "E", [getTodayMY(), userName, senderPlatoId, answerText || "(Lampiran gambar)"]);

    return ctx.reply(`✅ Terima kasih ${mention(ctx.from.id, userName)}! Penyertaan event anda telah berjaya.`, {
      parse_mode: "HTML", reply_to_message_id: ctx.message.message_id
    });
  }
  bot.command("submit", (ctx) => handleSubmission(ctx, ctx.message.text, null));

  // ================= SUGGESTION (TOPIC 7 + TAB Suggestions) =================
  async function handleSuggestion(ctx, rawText, media = null) {
    const suggestionText = rawText.replace(/^\/suggest(?:ion)?(?:@\w+)?\s*/i, "").trim().slice(0, 1000);
    if (!suggestionText) {
      return ctx.reply(
        [`❌ Format salah! Sila tulis cadangan anda.`, `💡 Contoh: <code>/suggest Tambah event baru hujung minggu</code>`].join(NL),
        { parse_mode: "HTML", reply_to_message_id: ctx.message.message_id }
      );
    }

    const id = String(Date.now());
    const sug = {
      id, originChatId: ctx.chat.id, userId: ctx.from.id,
      userName: ctx.from.first_name || ctx.from.username || String(ctx.from.id),
      senderPlatoId: userPlatoIds.get(ctx.from.id) || "-",
      text: suggestionText, hasMedia: Boolean(media), done: false, sheetRow: null,
    };
    suggestions.set(id, sug);

    const text = [
      `🌷 𝙲𝚊𝚍𝚊𝚗𝚐𝚊𝚗`,
      THEME.divider,
      `👤 Daripada  : ${mention(sug.userId, sug.userName)} (<code>${esc(sug.senderPlatoId)}</code>)`,
      `📝 Cadangan : ${esc(sug.text)}`,
      `⏳ Status   : Menunggu Admin`,
    ].join(NL);

    const buttons = Markup.inlineKeyboard([[Markup.button.callback("✅", `tg_sug:approve:${id}`), Markup.button.callback("❎", `tg_sug:reject:${id}`)]]);
    const sent = media?.type === "photo"
      ? await bot.telegram.sendPhoto(LOG_CHAT_ID, media.fileId, { caption: text, parse_mode: "HTML", message_thread_id: LOG_TOPICS.suggestion, ...buttons }).catch(() => null)
      : await bot.telegram.sendMessage(LOG_CHAT_ID, text, { parse_mode: "HTML", message_thread_id: LOG_TOPICS.suggestion, ...buttons }).catch(() => null);

    if (!sent) return ctx.reply("❌ Gagal menghantar cadangan ke Log Channel.");

    sug.sheetRow = await sheetAppendRow(SHEET_TABS.suggestion, "F", [getTodayMY(), `${sug.userName} (${sug.senderPlatoId})`, sug.text, "Menunggu", "-"]);

    return ctx.reply(`💌 Terima kasih ${mention(sug.userId, sug.userName)}! Cadangan anda telah dihantar.`, {
      parse_mode: "HTML", reply_to_message_id: ctx.message.message_id
    });
  }
  bot.command(["suggest", "suggestion"], (ctx) => handleSuggestion(ctx, ctx.message.text));

  bot.action(/^tg_sug:(approve|reject):(.+)$/, async (ctx) => {
    if (!isTgAdmin(ctx)) return ctx.answerCbQuery("❌ Hanya Admin boleh uruskan cadangan!", { show_alert: true });
    const [, status, id] = ctx.match;
    const sug = suggestions.get(id);
    if (!sug || sug.done) return ctx.answerCbQuery("⚠️ Cadangan ini sudah selesai diproses.", { show_alert: true });
    if (status === "reject") return startRejectPrompt(ctx, "suggestion", id, ctx.chat.id, ctx.callbackQuery.message.message_id, LOG_TOPICS.suggestion, sug.hasMedia);

    sug.done = true;
    const adminName = ctx.from.first_name || ctx.from.username || "Admin";
    await ctx.answerCbQuery("✅ Cadangan diterima!");

    const updatedText = [
      `🌷 𝙲𝚊𝚍𝚊𝚗𝚐𝚊𝚗`, THEME.divider,
      `👤 Daripada  : ${mention(sug.userId, sug.userName)} (<code>${esc(sug.senderPlatoId)}</code>)`,
      `📝 Cadangan : ${esc(sug.text)}`, `⏳ Status   : ✅ Diterima (${esc(adminName)})`,
    ].join(NL);

    if (sug.hasMedia) await ctx.editMessageCaption(updatedText, { parse_mode: "HTML" }).catch(() => {});
    else await ctx.editMessageText(updatedText, { parse_mode: "HTML" }).catch(() => {});

    sheetUpdateStatus(SHEET_TABS.suggestion, sug.sheetRow, "E", "F", "✅ Diterima", adminName);
    await bot.telegram.sendMessage(sug.originChatId, `✅ ${mention(sug.userId, sug.userName)}, cadangan anda telah diterima.`, { parse_mode: "HTML" }).catch(() => {});
  });

  // ================= CLAIM (TOPIC 4 + TAB Giveaway) =================
  bot.command("claim", async (ctx) => {
    if (!claimOpen) {
      return ctx.reply("🔒 Maaf, tuntutan hadiah sedang ditutup buat masa ini.", {
        parse_mode: "HTML", reply_to_message_id: ctx.message.message_id
      });
    }

    const parts = ctx.message.text.trim().split(/\s+/);
    const platoLink = parts[1];
    const item = parts.slice(2).join(" ");
    if (!platoLink || !item || !/^https?:\/\//i.test(platoLink)) {
      return ctx.reply([`❌ Format salah! Sila sertakan <b>Link Plato</b> dan <b>Item</b>.`, `💡 Contoh: <code>/claim https://platoapp.com/link/xxx Nova Bubble</code>`].join(NL), { parse_mode: "HTML" });
    }

    const platoIdMatch = platoLink.match(/link\/([a-zA-Z0-9_-]+)/i) || [null, "-"];
    const winInfo = recentWins.get(ctx.from.id);
    const platoId = winInfo?.platoId || userPlatoIds.get(ctx.from.id) || platoIdMatch[1] || platoLink.split("/").pop();
    const giveawayTitle = winInfo?.prize || item;
    const id = String(Date.now());
    const claim = {
      id, originChatId: ctx.chat.id, userId: ctx.from.id,
      userName: ctx.from.first_name || ctx.from.username || String(ctx.from.id),
      platoLink, platoId, item, giveawayTitle, done: false,
    };
    claims.set(id, claim);

    const targetChatId = CLAIM_CHAT_ID || ctx.chat.id;
    const sent = await bot.telegram
      .sendMessage(
        targetChatId,
        MESSAGES.claimRequest(claim.userId, esc(claim.userName), esc(claim.platoId), esc(claim.platoLink), esc(claim.item), esc(claim.giveawayTitle)),
        {
          parse_mode: "HTML", disable_web_page_preview: true, message_thread_id: LOG_TOPICS.claim,
          ...Markup.inlineKeyboard([[Markup.button.callback("✅", `tg_claim:approve:${id}`), Markup.button.callback("❎", `tg_claim:reject:${id}`)]]),
        }
      )
      .catch(() => null);

    if (!sent) return ctx.reply("❌ Gagal hantar claim ke group Admin.");
    if (String(targetChatId) !== String(ctx.chat.id)) {
      await ctx.reply(MESSAGES.claimSubmitted(claim.userId, esc(claim.userName), esc(claim.item)), { parse_mode: "HTML", reply_to_message_id: ctx.message.message_id });
    }
  });

  bot.action(/^tg_claim:(approve|reject):(.+)$/, async (ctx) => {
    if (!isTgAdmin(ctx)) return ctx.answerCbQuery("❌ Hanya Admin boleh menguruskan tuntutan!", { show_alert: true });
    const [, status, id] = ctx.match;
    const claim = claims.get(id);
    if (!claim || claim.done) return ctx.answerCbQuery("⚠️ Tuntutan ini sudah diselesaikan.", { show_alert: true });
    if (status === "reject") return startRejectPrompt(ctx, "claim", id, ctx.chat.id, ctx.callbackQuery.message.message_id, LOG_TOPICS.claim, false);

    claim.done = true;
    const adminName = ctx.from.first_name || ctx.from.username || "Admin";
    const dbResult = await updateUserBalance(claim.platoId, claim.item);
    const statusText = dbResult.success ? `✅ Diterima &amp; Auto (${esc(adminName)})` : `✅ Diterima (${esc(adminName)})`;

    await ctx.answerCbQuery("✅ Tuntutan diterima!");
    await ctx.editMessageText(
      MESSAGES.claimRequest(claim.userId, esc(claim.userName), esc(claim.platoId), esc(claim.platoLink), esc(claim.item), esc(claim.giveawayTitle), statusText),
      { parse_mode: "HTML", disable_web_page_preview: true }
    ).catch(() => {});

    await bot.telegram.sendMessage(claim.originChatId, MESSAGES.claimApprovedUser(claim.userId, esc(claim.userName), esc(claim.item)), { parse_mode: "HTML" }).catch(() => {});
    sheetMarkClaimed({ platoId: claim.platoId, teleId: claim.userId, itemWin: claim.item, approvedBy: adminName });
  });

  // ================= REPORT (TOPIC 5 + TAB Reports) =================
  async function handleReport(ctx, rawText, media = null) {
    const parts = rawText.trim().split(/\s+/);
    const platoId = parts[1];
    const reason = parts.slice(2).join(" ").slice(0, 500);
    if (!platoId) {
      return ctx.reply([`❌ Format salah! Sila sertakan <b>ID Plato</b> dan sebab.`, `💡 Contoh: <code>/report ID_Plato Guna bot haram</code>`].join(NL), { parse_mode: "HTML", reply_to_message_id: ctx.message.message_id });
    }

    const id = String(Date.now());
    const report = {
      id, originChatId: ctx.chat.id, userId: ctx.from.id,
      userName: ctx.from.first_name || ctx.from.username || String(ctx.from.id),
      reporterPlatoId: userPlatoIds.get(ctx.from.id) || "-",
      platoId: platoId.slice(0, 50), reason: reason || "Tiada keterangan lanjut",
      hasMedia: Boolean(media), done: false, sheetRow: null,
    };
    reports.set(id, report);

    const text = [
      `${THEME.alert} 𝚁𝚎𝚙𝚘𝚛𝚝`, THEME.divider,
      `👤 Pelapor : ${mention(report.userId, report.userName)} (<code>${esc(report.reporterPlatoId)}</code>)`,
      `🎮 ID      : <code>${esc(report.platoId)}</code>`,
      `📝 Sebab   : ${esc(report.reason)}`, `⏳ Status  : Menunggu Admin`,
    ].join(NL);

    const buttons = Markup.inlineKeyboard([[Markup.button.callback("✅", `tg_report:approve:${id}`), Markup.button.callback("❎", `tg_report:reject:${id}`)]]);
    const targetChatId = REPORT_CHAT_ID || ctx.chat.id;
    const sent = media?.type === "photo"
      ? await bot.telegram.sendPhoto(targetChatId, media.fileId, { caption: text, parse_mode: "HTML", message_thread_id: LOG_TOPICS.report, ...buttons }).catch(() => null)
      : await bot.telegram.sendMessage(targetChatId, text, { parse_mode: "HTML", message_thread_id: LOG_TOPICS.report, ...buttons }).catch(() => null);

    if (!sent) return ctx.reply("❌ Gagal hantar laporan ke group Admin.");
    reportByLogMsgId.set(sent.message_id, report);

    report.sheetRow = await sheetAppendRow(SHEET_TABS.report, "G", [getTodayMY(), `${report.userName} (${report.reporterPlatoId})`, report.platoId, report.reason, "Menunggu", "-"]);

    if (String(targetChatId) !== String(ctx.chat.id)) {
      await ctx.reply(`🔎 ${mention(report.userId, report.userName)}, laporan untuk ID Plato <code>${esc(report.platoId)}</code> telah dihantar untuk siasatan admin!`, { parse_mode: "HTML", reply_to_message_id: ctx.message.message_id });
    }
  }
  bot.command("report", (ctx) => handleReport(ctx, ctx.message.text));

  bot.action(/^tg_report:(approve|reject):(.+)$/, async (ctx) => {
    if (!isTgAdmin(ctx)) return ctx.answerCbQuery("❌ Hanya Admin boleh uruskan laporan!", { show_alert: true });
    const [, status, id] = ctx.match;
    const report = reports.get(id);
    if (!report || report.done) return ctx.answerCbQuery("⚠️ Laporan ini sudah selesai diproses.", { show_alert: true });
    if (status === "reject") return startRejectPrompt(ctx, "report", id, ctx.chat.id, ctx.callbackQuery.message.message_id, LOG_TOPICS.report, report.hasMedia);

    report.done = true;
    const adminName = ctx.from.first_name || ctx.from.username || "Admin";
    await ctx.answerCbQuery("✅ Laporan diterima!");

    const updatedText = [
      `${THEME.alert} 𝚁𝚎𝚙𝚘𝚛𝚝`, THEME.divider,
      `👤 Pelapor : ${mention(report.userId, report.userName)} (<code>${esc(report.reporterPlatoId)}</code>)`,
      `🎮 ID      : <code>${esc(report.platoId)}</code>`,
      `📝 Sebab   : ${esc(report.reason)}`, `⏳ Status  : ✅ Diterima (${esc(adminName)})`,
    ].join(NL);

    if (report.hasMedia) await ctx.editMessageCaption(updatedText, { parse_mode: "HTML" }).catch(() => {});
    else await ctx.editMessageText(updatedText, { parse_mode: "HTML" }).catch(() => {});

    sheetUpdateStatus(SHEET_TABS.report, report.sheetRow, "F", "G", "✅ Diterima", adminName);
    await bot.telegram.sendMessage(report.originChatId, `✅ ${mention(report.userId, report.userName)}, laporan untuk ID Plato <code>${esc(report.platoId)}</code> telah diterima dan selesai disemak.`, { parse_mode: "HTML" }).catch(() => {});
  });

  // ================= GIVEAWAY & REROLL =================
  const buildJoinButton = (msgId, ctx) => {
    const botUsername = bot.botInfo?.username || ctx?.botInfo?.username || "";
    if (!botUsername) return {};
    return Markup.inlineKeyboard([[Markup.button.url("🎉 Join Giveaway", `https://t.me/${botUsername}?start=join_gwy_${msgId}`)]]);
  };

  async function handleCreateGiveaway(ctx, rawText, photoFileId = null, isChannel = false) {
    if (!isChannel && !isTgAdmin(ctx)) return ctx.reply("❌ Hanya Admin boleh mulakan giveaway!");
    const parts = rawText.trim().split(/\s+/);
    const mins = parseInt(parts[1], 10);
    const winnersCount = parseInt(parts[2], 10);
    const prize = parts.slice(3).join(" ");

    if (isNaN(mins) || mins <= 0 || isNaN(winnersCount) || winnersCount <= 0 || !prize) {
      const errMsg = await bot.telegram.sendMessage(ctx.chat.id, [`❌ Format: <code>/giveaway &lt;minit&gt; &lt;pemenang&gt; &lt;prize&gt;</code>`, `💡 Contoh: <code>/giveaway 5 1 1000 Coins</code>`].join(NL), { parse_mode: "HTML" }).catch(() => null);
      if (isChannel && errMsg) setTimeout(() => bot.telegram.deleteMessage(ctx.chat.id, errMsg.message_id).catch(() => {}), 8000);
      return;
    }

    const game = { chatId: ctx.chat.id, msgId: null, prize, winnersCount, endTime: Date.now() + mins * 60 * 1000, participants: new Map(), winners: new Set(), ended: false, timer: null, photoFileId, lastText: "", updateMsg: null };
    const msg = photoFileId
      ? await bot.telegram.sendPhoto(ctx.chat.id, photoFileId, { caption: "⌛ Memulakan giveaway...", parse_mode: "HTML" }).catch(() => null)
      : await bot.telegram.sendMessage(ctx.chat.id, "⌛ Memulakan giveaway...", { parse_mode: "HTML" }).catch(() => null);
    if (!msg) return;

    game.msgId = msg.message_id;
    giveaways.set(msg.message_id, game);
    await bot.telegram.pinChatMessage(game.chatId, game.msgId, { disable_notification: false }).catch(() => {});

    const updateGwyMsgText = async (ended = false) => {
      const gwyText = MESSAGES.giveawayStatus(esc(game.prize), game.winnersCount, formatTimeLeft(game.endTime - Date.now()), game.participants.size, ended);
      if (!ended && gwyText === game.lastText) return;
      game.lastText = gwyText;
      const extra = ended ? {} : buildJoinButton(game.msgId, ctx);
      if (game.photoFileId) await bot.telegram.editMessageCaption(game.chatId, game.msgId, undefined, gwyText, { parse_mode: "HTML", ...extra }).catch(() => {});
      else await bot.telegram.editMessageText(game.chatId, game.msgId, undefined, gwyText, { parse_mode: "HTML", ...extra }).catch(() => {});
    };

    game.updateMsg = updateGwyMsgText;
    await updateGwyMsgText(false);
    game.timer = setInterval(async () => { if (game.ended || Date.now() >= game.endTime) { clearInterval(game.timer); return; } await updateGwyMsgText(false); }, 60_000);

    setTimeout(async () => {
      clearInterval(game.timer);
      if (game.ended) return;
      game.ended = true;
      const entries = [...game.participants.entries()];
      await updateGwyMsgText(true);
      await bot.telegram.unpinChatMessage(game.chatId, game.msgId).catch(() => {});
      if (entries.length === 0) return bot.telegram.sendMessage(game.chatId, `😢 Giveaway <b>${esc(prize)}</b> tamat tanpa penyertaan.`, { parse_mode: "HTML" }).catch(() => {});

      const winners = pickRandom(entries, Math.min(game.winnersCount, entries.length));
      for (const [uid, p] of winners) {
        game.winners.add(uid);
        recentWins.set(uid, { prize: game.prize, platoId: p.platoId });
        await sheetAddWinner({ platoId: p.platoId, teleId: uid, itemWin: game.prize });
      }

      const winnerLines = winners.map(([uid, p]) => `• ${mention(uid, p.name)} (<code>${esc(p.platoId)}</code>)`).join(NL);
      const winMsg = await bot.telegram.sendMessage(game.chatId, MESSAGES.giveawayWinners(esc(prize), winnerLines), { parse_mode: "HTML" }).catch(() => null);
      if (winMsg) giveaways.set(winMsg.message_id, game);

      await bot.telegram.sendMessage(LOG_CHAT_ID, [`🗂️ 𝙶𝚒𝚟𝚎𝚊𝚠𝚊𝚢 𝙻𝚘𝚐`, THEME.divider, `🎁 Prize   : ${esc(prize)}`, `👥 Peserta : ${entries.length}`, `🏆 Pemenang:${NL}${winnerLines}`].join(NL), { parse_mode: "HTML", message_thread_id: LOG_TOPICS.giveaway }).catch(() => {});
    }, mins * 60 * 1000);
  }

  async function handleReroll(ctx, rawText, replyId, isChannel = false) {
    if (!isChannel && !isTgAdmin(ctx)) return ctx.reply("❌ Hanya Admin boleh reroll giveaway!");
    const sendInfo = async (text) => {
      const m = await bot.telegram.sendMessage(ctx.chat.id, text, { parse_mode: "HTML" }).catch(() => null);
      if (isChannel && m) setTimeout(() => bot.telegram.deleteMessage(ctx.chat.id, m.message_id).catch(() => {}), 8000);
    };
    if (!replyId) return sendInfo("❌ Sila <b>Reply</b> pada mesej giveaway atau mesej pemenang dengan <code>/reroll</code>.");
    const game = giveaways.get(replyId);
    if (!game) return sendInfo("❌ Data giveaway tidak ditemui (mungkin bot pernah restart).");
    if (!game.ended) return sendInfo("⏳ Giveaway ini masih berjalan, belum tamat.");

    const count = Math.max(1, parseInt(rawText.trim().split(/\s+/)[1], 10) || 1);
    const eligible = [...game.participants.entries()].filter(([uid]) => !game.winners.has(uid));
    if (eligible.length === 0) return sendInfo("⚠️ Tiada peserta lain yang tinggal untuk di-reroll.");

    const newWinners = pickRandom(eligible, Math.min(count, eligible.length));
    for (const [uid, p] of newWinners) {
      game.winners.add(uid);
      recentWins.set(uid, { prize: game.prize, platoId: p.platoId });
      await sheetAddWinner({ platoId: p.platoId, teleId: uid, itemWin: game.prize });
    }

    const winnerLines = newWinners.map(([uid, p]) => `• ${mention(uid, p.name)} (<code>${esc(p.platoId)}</code>)`).join(NL);
    const rerollMsg = await bot.telegram.sendMessage(ctx.chat.id, [`🔄 𝚁𝚎𝚛𝚘𝚕𝚕 𝚆𝚒𝚗𝚗𝚎𝚛`, THEME.divider, winnerLines, `🎁 Prize : ${esc(game.prize)}`, THEME.divider, `📌 Cara claim:`, `DM @PlatoMyBot`, `<code>/claim [Link Friend Plato] [Item List]</code>`].join(NL), { parse_mode: "HTML" }).catch(() => null);
    if (rerollMsg) giveaways.set(rerollMsg.message_id, game);

    await bot.telegram.sendMessage(LOG_CHAT_ID, [`🔄 𝚁𝚎𝚛𝚘𝚕𝚕 𝙻𝚘𝚐`, THEME.divider, `🎁 Prize   : ${esc(game.prize)}`, `🏆 Pemenang Baru:${NL}${winnerLines}`].join(NL), { parse_mode: "HTML", message_thread_id: LOG_TOPICS.giveaway }).catch(() => {});
  }

  bot.command("giveaway", (ctx) => handleCreateGiveaway(ctx, ctx.message.text, null, false));
  bot.command("reroll", (ctx) => handleReroll(ctx, ctx.message.text, ctx.message.reply_to_message?.message_id, false));

  bot.on("channel_post", async (ctx) => {
    const post = ctx.channelPost;
    const rawText = (post.text || post.caption || "").trim();
    if (!rawText) return;
    const photoFileId = post.photo ? post.photo[post.photo.length - 1].file_id : null;
    if (/^\/giveaway(?:@\w+)?(?:\s|$)/i.test(rawText)) { await bot.telegram.deleteMessage(ctx.chat.id, post.message_id).catch(() => {}); return handleCreateGiveaway(ctx, rawText, photoFileId, true); }
    if (/^\/reroll(?:@\w+)?(?:\s|$)/i.test(rawText)) { await bot.telegram.deleteMessage(ctx.chat.id, post.message_id).catch(() => {}); return handleReroll(ctx, rawText, post.reply_to_message?.message_id, true); }
    if (/^\/chatid(?:@\w+)?(?:\s|$)/i.test(rawText)) { await bot.telegram.deleteMessage(ctx.chat.id, post.message_id).catch(() => {}); return bot.telegram.sendMessage(ctx.chat.id, `🆔 Channel ID: <code>${ctx.chat.id}</code>`, { parse_mode: "HTML" }).catch(() => {}); }
  });

  bot.on("photo", (ctx, next) => {
    const caption = (ctx.message.caption || "").trim();
    const photoFileId = ctx.message.photo[ctx.message.photo.length - 1].file_id;
    if (/^\/register(?:@\w+)?(?:\s|$)/i.test(caption)) return handleRegister(ctx, caption, { type: "photo", fileId: photoFileId });
    if (/^\/submit(?:@\w+)?(?:\s|$)/i.test(caption)) return handleSubmission(ctx, caption, { type: "photo", fileId: photoFileId });
    if (/^\/report(?:@\w+)?(?:\s|$)/i.test(caption)) return handleReport(ctx, caption, { type: "photo", fileId: photoFileId });
    if (/^\/giveaway(?:@\w+)?(?:\s|$)/i.test(caption)) return handleCreateGiveaway(ctx, caption, photoFileId, false);
    if (/^\/suggest(?:ion)?(?:@\w+)?(?:\s|$)/i.test(caption)) return handleSuggestion(ctx, caption, { type: "photo", fileId: photoFileId });
    return next();
  });

  bot.on("text", async (ctx) => {
    const replyToId = ctx.message.reply_to_message?.message_id;
    const threadId = ctx.message.message_thread_id || 0;
    const job = (replyToId && pendingRejects.get(String(replyToId))) || pendingRejects.get(`user:${ctx.from.id}:${threadId}`);

    if (job && isTgAdmin(ctx) && String(ctx.chat.id) === String(job.logChatId)) {
      pendingRejects.delete(String(job.promptMsgId));
      pendingRejects.delete(`user:${job.adminId}:${job.threadId || 0}`);
      const rawMsg = ctx.message.text.trim();
      await bot.telegram.deleteMessage(job.logChatId, job.promptMsgId).catch(() => {});
      await bot.telegram.deleteMessage(job.logChatId, ctx.message.message_id).catch(() => {});
      if (/^\/batal/i.test(rawMsg)) return;

      const safeReason = esc(rawMsg === "-" ? "" : rawMsg.slice(0, 400));
      const statusText = `❎ Tidak Diterima (${esc(job.adminName)})`;

      if (job.type === "claim") {
        const claim = claims.get(job.id);
        if (!claim || claim.done) return;
        claim.done = true;
        await bot.telegram.editMessageText(job.logChatId, job.logMsgId, undefined, MESSAGES.claimRequest(claim.userId, esc(claim.userName), esc(claim.platoId), esc(claim.platoLink), esc(claim.item), esc(claim.giveawayTitle), statusText, safeReason), { parse_mode: "HTML", disable_web_page_preview: true }).catch(() => {});
        await bot.telegram.sendMessage(claim.originChatId, MESSAGES.claimRejectedUser(claim.userId, esc(claim.userName), esc(claim.item), safeReason), { parse_mode: "HTML" }).catch(() => {});
        return;
      }

      if (job.type === "report") {
        const report = reports.get(job.id);
        if (!report || report.done) return;
        report.done = true;
        const lines = [`${THEME.alert} 𝚁𝚎𝚙𝚘𝚛𝚝`, THEME.divider, `👤 Pelapor : ${mention(report.userId, report.userName)} (<code>${esc(report.reporterPlatoId)}</code>)`, `🎮 ID      : <code>${esc(report.platoId)}</code>`, `📝 Sebab   : ${esc(report.reason)}`, `⏳ Status  : ${statusText}`];
        if (safeReason) lines.push(`💬 Nota    : ${safeReason}`);
        if (job.hasMedia) await bot.telegram.editMessageCaption(job.logChatId, job.logMsgId, undefined, lines.join(NL), { parse_mode: "HTML" }).catch(() => {});
        else await bot.telegram.editMessageText(job.logChatId, job.logMsgId, undefined, lines.join(NL), { parse_mode: "HTML" }).catch(() => {});
        sheetUpdateStatus(SHEET_TABS.report, report.sheetRow, "F", "G", "❎ Ditolak", job.adminName);
        const userMsg = safeReason ? `❎ ${mention(report.userId, report.userName)}, laporan untuk ID Plato <code>${esc(report.platoId)}</code> tidak diterima.${NL}💬 Sebab : ${safeReason}` : `❎ ${mention(report.userId, report.userName)}, laporan untuk ID Plato <code>${esc(report.platoId)}</code> tidak diterima.`;
        await bot.telegram.sendMessage(report.originChatId, userMsg, { parse_mode: "HTML" }).catch(() => {});
        return;
      }

      if (job.type === "suggestion") {
        const sug = suggestions.get(job.id);
        if (!sug || sug.done) return;
        sug.done = true;
        const lines = [`🌷 𝙲𝚊𝚍𝚊𝚗𝚐𝚊𝚗`, THEME.divider, `👤 Daripada  : ${mention(sug.userId, sug.userName)} (<code>${esc(sug.senderPlatoId)}</code>)`, `📝 Cadangan : ${esc(sug.text)}`, `⏳ Status   : ${statusText}`];
        if (safeReason) lines.push(`💬 Nota     : ${safeReason}`);
        if (job.hasMedia) await bot.telegram.editMessageCaption(job.logChatId, job.logMsgId, undefined, lines.join(NL), { parse_mode: "HTML" }).catch(() => {});
        else await bot.telegram.editMessageText(job.logChatId, job.logMsgId, undefined, lines.join(NL), { parse_mode: "HTML" }).catch(() => {});
        sheetUpdateStatus(SHEET_TABS.suggestion, sug.sheetRow, "E", "F", "❎ Ditolak", job.adminName);
        const userMsg = safeReason ? `❎ ${mention(sug.userId, sug.userName)}, cadangan anda tidak diterima.${NL}💬 Sebab : ${safeReason}` : `❎ ${mention(sug.userId, sug.userName)}, cadangan anda tidak diterima.`;
        await bot.telegram.sendMessage(sug.originChatId, userMsg, { parse_mode: "HTML" }).catch(() => {});
        return;
      }
    }

    // Admin reply terus pada mesej log Report (Topik 5)
    const targetReport = replyToId && reportByLogMsgId.get(replyToId);
    if (targetReport && isTgAdmin(ctx) && String(ctx.chat.id) === String(REPORT_CHAT_ID || LOG_CHAT_ID)) {
      const replyText = ctx.message.text.trim();
      if (!replyText.startsWith("/")) {
        await bot.telegram.sendMessage(
          targetReport.originChatId,
          [
            `📩 𝙱𝚊𝚕𝚊𝚜𝚊𝚗 𝙰𝚍𝚖𝚒𝚗 (𝚁𝚎𝚙𝚘𝚛𝚝)`,
            THEME.divider,
            `👤 Kepada : ${mention(targetReport.userId, targetReport.userName)}`,
            `🎮 ID     : <code>${esc(targetReport.platoId)}</code>`,
            `💬 Mesej  : ${esc(replyText)}`,
          ].join(NL),
          { parse_mode: "HTML" }
        ).catch(() => {});
        return ctx.reply("✅ Balasan telah dihantar kepada pemain.", {
          reply_to_message_id: ctx.message.message_id,
        });
      }
    }

    const gwyId = userRegistrationState.get(ctx.from.id);
    if (!gwyId) return;
    const game = giveaways.get(gwyId);
    if (!game || game.ended) { userRegistrationState.delete(ctx.from.id); return ctx.reply("❌ Maaf, giveaway ini telah pun tamat."); }

    const platoId = ctx.message.text.trim();
    if (platoId.startsWith("/")) return ctx.reply("⚠️ ID Plato tidak boleh bermula dengan command `/`. Sila taip ID Plato yang betul:");

    if (isBannedFromGiveaway(ctx.from.id) || isBannedFromGiveaway(platoId)) {
      userRegistrationState.delete(ctx.from.id);
      return ctx.reply("❌ Maaf, ID ini tidak dibenarkan menyertai giveaway ini.");
    }

    const name = ctx.from.first_name || ctx.from.username || String(ctx.from.id);
    game.participants.set(ctx.from.id, { name, platoId });
    userPlatoIds.set(ctx.from.id, platoId);
    userRegistrationState.delete(ctx.from.id);

    await ctx.reply(MESSAGES.registrationSuccess(esc(platoId), esc(game.prize)), { parse_mode: "HTML" });
    if (game.updateMsg) await game.updateMsg(false);
  });

  bot.telegram.setMyCommands([
    { command: "claim", description: "Giveaway Claim - /claim [Plato Friend Link] [List Item]" },
    { command: "register", description: "Registration - /register [Plato ID]" },
    { command: "submit", description: "Event - /submit [Answer/Picture]" },
    { command: "report", description: "Report Bug/Player - /report [Report Info]" },
    { command: "suggest", description: "Suggestions - /suggest [Suggestion List]" },
    { command: "help", description: "Help" },
  ]).catch(() => {});

  checkAndMirrorChannel();
  setInterval(checkAndMirrorChannel, MIRROR_INTERVAL_MS);

  bot.launch(() => console.log("✅ Bot Telegram berjaya dihidupkan!"));

  const shutdown = async (signal) => {
    try { bot.stop(signal); } catch {}
    try { await pool.end(); } catch {}
    process.exit(0);
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}
