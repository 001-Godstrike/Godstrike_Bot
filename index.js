require("dns").setServers(["8.8.8.8", "1.1.1.1"]);

const fs = require("fs");
const path = require("path");
const http = require("http");
const { execFile } = require("child_process");

// ── Load .env once ──
if (fs.existsSync(".env")) {
    if (typeof process.loadEnvFile === "function") {
        try { process.loadEnvFile(".env"); } catch {}
    } else {
        try {
            const lines = fs.readFileSync(".env", "utf8").split(/\r?\n/);
            for (const line of lines) {
                const t = line.trim();
                if (!t || t.startsWith("#")) continue;
                const eq = t.indexOf("=");
                if (eq === -1) continue;
                const k = t.slice(0, eq).trim();
                let v = t.slice(eq + 1).trim();
                if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
                if (!(k in process.env)) process.env[k] = v;
            }
        } catch {}
    }
}

// ── Health server ──
http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("GodstrikeBot is alive!");
}).listen(process.env.PORT || 3000, "0.0.0.0");

// ── Dependencies ──
const {
    default: makeWASocket,
    fetchLatestBaileysVersion,
    fetchLatestWaWebVersion,
    DisconnectReason,
    jidDecode,
    downloadMediaMessage,
    normalizeMessageContent,
    Browsers,
    initAuthCreds,
    BufferJSON,
    proto,
} = require("@whiskeysockets/baileys");

const { MongoClient } = require("mongodb");
const { Telegraf } = require("telegraf");
const Groq = require("groq-sdk");
const pino = require("pino");
const axios = require("axios");
const mathjs = require("mathjs");
const translate = require("@vitalets/google-translate-api");
const {
    DEFAULT_TERMS: ANTIBULLY_DEFAULT_TERMS,
    detectFoulLanguage,
    normalizeForWordList,
} = require("./profanityDict");

// Lazy sharp (won't crash boot if missing)
let _sharp = null;
function getSharp() {
    if (!_sharp) {
        try { _sharp = require("sharp"); }
        catch (err) { throw new Error("sharp not installed: " + err.message); }
    }
    return _sharp;
}

// Lazy ffmpeg
let _ffmpeg = null;
function getFfmpeg() {
    if (!_ffmpeg) {
        const ffmpeg = require("fluent-ffmpeg");
        if (process.env.FFMPEG_PATH) ffmpeg.setFfmpegPath(process.env.FFMPEG_PATH);
        _ffmpeg = ffmpeg;
    }
    return _ffmpeg;
}

// ── Config ──
const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const GROQ_KEY = process.env.GROQ_KEY;
const SUPREME_OWNER = process.env.SUPREME_OWNER || "";
const SUPREME_TELEGRAM_ID = Number(process.env.SUPREME_TELEGRAM_ID || 0);
const MALVRYX_API_KEY = process.env.MALVRYX_API_KEY || "";
const YOUTUBE_COOKIE = process.env.YOUTUBE_COOKIE || "";
const DEFAULT_PREFIX = ".";
const SESSION_DIR = "./sessions";
const DEFAULT_OWNER_NAME = "Godstrike";
const DEFAULT_BOT_NAME = "GODSTRIKEBOT 2.0";

if (!TELEGRAM_TOKEN) throw new Error("Missing TELEGRAM_TOKEN in .env");
if (!GROQ_KEY) throw new Error("Missing GROQ_KEY in .env");
if (SUPREME_OWNER && !/^\d{7,15}$/.test(SUPREME_OWNER)) {
    throw new Error("SUPREME_OWNER must be a phone number (7-15 digits)");
}

const tgBot = new Telegraf(TELEGRAM_TOKEN);
const groq = new Groq({ apiKey: GROQ_KEY });

const sessions = {};
const mutedUsers = {};
const warns = {};
const tictactoeGames = {};
const triviaSessions = {};
const afkUsers = {};
const botStartTime = Date.now();
const usageStats = {};
const aiCooldowns = new Map();

// ── Mongo ──
let _mongoClientPromise = null;

async function getMongoClient() {
    if (!_mongoClientPromise) {
        if (!process.env.MONGO_URI) throw new Error("MONGO_URI not set");
        const opts = {
            serverSelectionTimeoutMS: 15000,
            connectTimeoutMS: 15000,
            socketTimeoutMS: 45000,
        };
        if (process.env.MONGO_URI.startsWith("mongodb+srv://")) opts.tls = true;
        _mongoClientPromise = new MongoClient(process.env.MONGO_URI, opts)
            .connect()
            .catch((err) => { _mongoClientPromise = null; throw err; });
    }
    return _mongoClientPromise;
}

async function getMongoAuthCollection() {
    try {
        const client = await getMongoClient();
        return client.db("godstrike_bot").collection("baileys_auth");
    } catch (err) { _mongoClientPromise = null; throw err; }
}
async function getMongoBotDb() {
    const client = await getMongoClient();
    return client.db("godstrike_bot");
}

async function useMongoAuthState(sessionId) {
    const prefix = String(sessionId);
    const writeData = async (data, key) => {
        try {
            const col = await getMongoAuthCollection();
            const serialized = JSON.stringify(data, BufferJSON.replacer);
            await col.updateOne(
                { _id: `${prefix}:${key}` },
                { $set: { value: serialized, sessionId: prefix, updatedAt: new Date() } },
                { upsert: true },
            );
        } catch (err) { _mongoClientPromise = null; throw err; }
    };
    const readData = async (key) => {
        try {
            const col = await getMongoAuthCollection();
            const doc = await col.findOne({ _id: `${prefix}:${key}` });
            if (!doc || !doc.value) return null;
            return JSON.parse(doc.value, BufferJSON.reviver);
        } catch (err) { _mongoClientPromise = null; throw err; }
    };
    const removeData = async (key) => {
        try {
            const col = await getMongoAuthCollection();
            await col.deleteOne({ _id: `${prefix}:${key}` });
        } catch (err) { _mongoClientPromise = null; throw err; }
    };
    const creds = (await readData("creds")) || initAuthCreds();
    return {
        state: {
            creds,
            keys: {
                get: async (type, ids) => {
                    const data = {};
                    await Promise.all(ids.map(async (id) => {
                        let value = await readData(`${type}-${id}`);
                        if (type === "app-state-sync-key" && value) {
                            value = proto.Message.AppStateSyncKeyData.fromObject(value);
                        }
                        data[id] = value;
                    }));
                    return data;
                },
                set: async (data) => {
                    const tasks = [];
                    for (const category in data) {
                        for (const id in data[category]) {
                            const value = data[category][id];
                            const key = `${category}-${id}`;
                            tasks.push(value ? writeData(value, key) : removeData(key));
                        }
                    }
                    await Promise.all(tasks);
                },
            },
        },
        saveCreds: () => writeData(creds, "creds"),
    };
}

// ── Utils ──
const decodeJidSafe = (id) => {
    if (!id) return id;
    if (/:\d+@/gi.test(id)) {
        const d = jidDecode(id) || {};
        return `${d.user}@${d.server}`;
    }
    return id;
};
const cleanNumber = (jid) => String(jid || "").replace(/[^0-9]/g, "");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function matchesParticipant(p, ...targets) {
    if (!p) return false;
    const cands = [p.id, p.lid, p.phoneNumber, p.jid].filter(Boolean).map(cleanNumber);
    return targets.filter(Boolean).map(cleanNumber).some((t) => t && cands.includes(t));
}
function isParticipantAdmin(p) {
    return Boolean(p && (p.admin === "admin" || p.admin === "superadmin" || p.isAdmin || p.isSuperAdmin));
}

const SAFE_MATH_FUNCTIONS = new Set([
    "abs","acos","asin","atan","atan2","cbrt","ceil","cos","cosh","exp","floor",
    "hypot","log","log10","log2","max","min","mod","nthRoot","pow","round",
    "sign","sin","sinh","sqrt","tan","tanh","trunc",
]);
const SAFE_MATH_SYMBOLS = new Set(["e","pi","tau","phi","E","PI"]);
function safeMathEvaluate(expr) {
    if (!expr || expr.length > 200) throw new Error("Expression too long or empty");
    const node = mathjs.parse(expr);
    let count = 0;
    node.traverse((n) => {
        if (++count > 100) throw new Error("Expression too complex");
        const t = n.type;
        if (t === "ConstantNode" || t === "OperatorNode" || t === "ParenthesisNode") return;
        if (t === "FunctionNode") {
            if (!SAFE_MATH_FUNCTIONS.has(n.fn?.name)) throw new Error(`Disallowed function: ${n.fn?.name}`);
            return;
        }
        if (t === "SymbolNode") {
            if (!SAFE_MATH_SYMBOLS.has(n.name) && !SAFE_MATH_FUNCTIONS.has(n.name)) {
                throw new Error(`Disallowed symbol: ${n.name}`);
            }
            return;
        }
        throw new Error(`Disallowed expression node: ${t}`);
    });
    return node.compile().evaluate({});
}

function extractContextInfo(content) {
    if (!content) return undefined;
    return content.extendedTextMessage?.contextInfo
        || content.imageMessage?.contextInfo
        || content.videoMessage?.contextInfo
        || content.audioMessage?.contextInfo
        || content.documentMessage?.contextInfo
        || content.stickerMessage?.contextInfo;
}
function unwrapViewOnceMessage(quotedMessage) {
    let current = quotedMessage;
    let hasWrapper = false;
    for (let i = 0; i < 5 && current; i++) {
        if (current.viewOnceMessage?.message) { hasWrapper = true; current = current.viewOnceMessage.message; }
        else if (current.viewOnceMessageV2?.message) { hasWrapper = true; current = current.viewOnceMessageV2.message; }
        else if (current.viewOnceMessageV2Extension?.message) { hasWrapper = true; current = current.viewOnceMessageV2Extension.message; }
        else if (current.ephemeralMessage?.message) { current = current.ephemeralMessage.message; }
        else break;
    }
    const mediaMsg = current?.imageMessage || current?.videoMessage || current?.audioMessage;
    return { content: current, mediaMsg, isViewOnce: Boolean(mediaMsg && (hasWrapper || mediaMsg.viewOnce)) };
}
function isQuotedFromMe(sock, contextInfo) {
    if (!contextInfo?.participant) return false;
    const p = cleanNumber(contextInfo.participant);
    return [sock.user?.id, sock.user?.lid].filter(Boolean).map(cleanNumber).includes(p);
}
function formatBoard(board) {
    return `${board.slice(0,3).join(" ")}\n${board.slice(3,6).join(" ")}\n${board.slice(6,9).join(" ")}`;
}

function readJsonSafe(p, fallback) {
    try {
        if (!fs.existsSync(p)) return fallback;
        return JSON.parse(fs.readFileSync(p, "utf8"));
    } catch (err) {
        console.error(`Corrupt JSON at ${p}:`, err.message);
        try { fs.renameSync(p, `${p}.corrupt-${Date.now()}`); } catch {}
        return fallback;
    }
}
function writeJsonAtomic(p, data) {
    try {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        const tmp = `${p}.tmp-${process.pid}-${Date.now()}`;
        fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
        fs.renameSync(tmp, p);
    } catch (err) { console.error(`Atomic write failed for ${p}:`, err.message); }
}

const checkNumberExists = async (sock, number) => {
    try {
        const jid = String(number).replace(/[^0-9]/g, "") + "@s.whatsapp.net";
        const [result] = await sock.onWhatsApp(jid);
        return Boolean(result?.exists);
    } catch { return false; }
};

// ── WA class ──
class WA {
    constructor(number) {
        const id = String(number ?? "").replace(/[^0-9]/g, "");
        if (id.length < 7 || id.length > 15) throw new Error(`Invalid session number: ${number}`);
        this.sessionId = id;
        this.sock = null;
        this.pairingUsed = false;
        this.connected = false;
        this.reconnecting = false;
        this._reconnectPromise = null;
        this._wsWatchdog = null;
        this.config = null;
        this.groupSettings = {};
        this.prefix = DEFAULT_PREFIX;
        this.claimCodes = {};
        this.ownerNumber = null;
        this.ownerLid = null;
        this.userNotes = {};
        this.privateMode = false;
        this.shadowbanned = {};
        this.frozenUsers = {};
        this.ratelimitData = {};
        this.botMessageKeys = {};
        this.mediaCache = {};
        this._mongoSaveQueue = {};
        this._reconnectAttempts = 0;
        this.messageLog = {};
        this.messageLogFile = path.join(SESSION_DIR, this.sessionId, "messageLog.json");
    }

    loadConfig() {
        const base = path.join(SESSION_DIR, this.sessionId);
        fs.mkdirSync(base, { recursive: true });
        const configPath = path.join(base, "config.json");
        const gsPath = path.join(base, "groupSettings.json");
        const notesPath = path.join(base, "userNotes.json");

        this.config = readJsonSafe(configPath, null);
        if (!this.config) {
            this.config = {
                ownerName: DEFAULT_OWNER_NAME,
                botName: DEFAULT_BOT_NAME,
                prefix: DEFAULT_PREFIX,
                ownerNumber: null,
                ownerLid: null,
                privateMode: false,
            };
            writeJsonAtomic(configPath, this.config);
        }
        if (this.config.ownerNumber) this.ownerNumber = this.config.ownerNumber;
        if (this.config.ownerLid) this.ownerLid = this.config.ownerLid;
        if (this.config.privateMode !== undefined) this.privateMode = this.config.privateMode;
        this.prefix = this.config.prefix || DEFAULT_PREFIX;

        this.groupSettings = readJsonSafe(gsPath, {}) || {};
        this.userNotes = readJsonSafe(notesPath, {}) || {};
        this.messageLog = readJsonSafe(this.messageLogFile, {}) || {};
    }

    persistSettingToMongo(kind, data) {
        if (!process.env.MONGO_URI) return Promise.resolve();
        const key = `${this.sessionId}:${kind}`;
        const prev = this._mongoSaveQueue[kind] || Promise.resolve();
        const next = prev.catch(() => {}).then(async () => {
            const db = await getMongoBotDb();
            await db.collection("bot_settings").updateOne(
                { _id: key },
                { $set: { _id: key, sessionId: String(this.sessionId), kind, value: JSON.stringify(data ?? {}), updatedAt: new Date() } },
                { upsert: true },
            );
        }).catch((err) => console.error(`Mongo ${kind} save error:`, err.message || err));
        this._mongoSaveQueue[kind] = next;
        return next;
    }

    async syncSettingsFromMongo() {
        if (!process.env.MONGO_URI) return;
        try {
            const db = await getMongoBotDb();
            const col = db.collection("bot_settings");
            const kinds = [
                { kind: "config", file: "config.json", getLocal: () => this.config, apply: (p) => {
                    if (p && typeof p === "object" && !Array.isArray(p)) {
                        this.config = { ...this.config, ...p };
                        if (this.config.ownerNumber !== undefined) this.ownerNumber = this.config.ownerNumber;
                        if (this.config.ownerLid !== undefined) this.ownerLid = this.config.ownerLid;
                        if (this.config.privateMode !== undefined) this.privateMode = this.config.privateMode;
                        this.prefix = this.config.prefix || DEFAULT_PREFIX;
                    }
                }, hasLocalData: () => Boolean(this.config && (this.ownerNumber || this.ownerLid || this.privateMode || (this.config.ownerName && this.config.ownerName !== DEFAULT_OWNER_NAME) || (this.config.botName && this.config.botName !== DEFAULT_BOT_NAME) || (this.config.prefix && this.config.prefix !== DEFAULT_PREFIX))) },
                { kind: "groupSettings", file: "groupSettings.json", getLocal: () => this.groupSettings, apply: (p) => { if (p && typeof p === "object" && !Array.isArray(p)) this.groupSettings = p; }, hasLocalData: () => Object.keys(this.groupSettings || {}).length > 0 },
                { kind: "userNotes", file: "userNotes.json", getLocal: () => this.userNotes, apply: (p) => { if (p && typeof p === "object" && !Array.isArray(p)) this.userNotes = p; }, hasLocalData: () => Object.keys(this.userNotes || {}).length > 0 },
            ];
            for (const item of kinds) {
                const key = `${this.sessionId}:${item.kind}`;
                const doc = await col.findOne({ _id: key });
                const localPath = path.join(SESSION_DIR, this.sessionId, item.file);
                if (doc && typeof doc.value === "string") {
                    try {
                        item.apply(JSON.parse(doc.value));
                        writeJsonAtomic(localPath, item.getLocal());
                    } catch (e) { console.error(`Mongo ${item.kind} parse:`, e.message || e); }
                } else if (item.hasLocalData()) {
                    await this.persistSettingToMongo(item.kind, item.getLocal());
                }
            }
            console.log("🗄️ Synced settings from Mongo:", this.sessionId);
        } catch (err) { console.error("Mongo settings sync:", err.message || err); }
    }

    saveConfig(syncMongo = true) {
        this.config.ownerNumber = this.ownerNumber;
        this.config.ownerLid = this.ownerLid;
        this.config.privateMode = this.privateMode;
        writeJsonAtomic(path.join(SESSION_DIR, this.sessionId, "config.json"), this.config);
        if (syncMongo) this.persistSettingToMongo("config", this.config);
    }
    saveGroupSettings(syncMongo = true) {
        writeJsonAtomic(path.join(SESSION_DIR, this.sessionId, "groupSettings.json"), this.groupSettings);
        if (syncMongo) this.persistSettingToMongo("groupSettings", this.groupSettings);
    }
    saveUserNotes(syncMongo = true) {
        writeJsonAtomic(path.join(SESSION_DIR, this.sessionId, "userNotes.json"), this.userNotes);
        if (syncMongo) this.persistSettingToMongo("userNotes", this.userNotes);
    }
    saveMessageLog() {
        for (const [jid, msgs] of Object.entries(this.messageLog)) {
            if (msgs.length > 200) this.messageLog[jid] = msgs.slice(-200);
        }
        writeJsonAtomic(this.messageLogFile, this.messageLog);
    }
    generateClaimCode() { return String(Math.floor(100000 + Math.random() * 900000)); }

    async handleAntibullyViolation({ jid, msg, sender, senderClean, bullyCheckText, isSupremeOwner, isBotOwner }) {
        let isSenderGroupAdmin = false;
        let botIsAdmin = false;
        let removeTarget = sender;
        try {
            const meta = await this.sock.groupMetadata(jid);
            const sp = meta.participants.find((p) => matchesParticipant(p, sender, msg.key.participantAlt));
            if (sp?.id) removeTarget = sp.id;
            const bp = meta.participants.find((p) => matchesParticipant(p, this.sock.user?.id, this.sock.user?.lid, this.sessionId));
            isSenderGroupAdmin = isParticipantAdmin(sp);
            botIsAdmin = isParticipantAdmin(bp);
        } catch (err) { console.error("Antibully metadata:", err.message); }

        const isAdminOrOwner = isSenderGroupAdmin || isSupremeOwner || isBotOwner;
        const trimmedLower = bullyCheckText.trim().toLowerCase();
        const prefixLower = String(this.prefix || DEFAULT_PREFIX).toLowerCase();
        if (isAdminOrOwner && trimmedLower.startsWith(prefixLower) && trimmedLower.slice(prefixLower.length).trim().startsWith("antibully")) return false;

        try { await this.sock.sendMessage(jid, { delete: msg.key }); } catch {}

        if (!this.groupSettings[jid]) this.groupSettings[jid] = {};
        if (!this.groupSettings[jid].antibullyWarns) this.groupSettings[jid].antibullyWarns = {};
        const warnCount = (this.groupSettings[jid].antibullyWarns[senderClean] || 0) + 1;
        this.groupSettings[jid].antibullyWarns[senderClean] = warnCount;
        this.saveGroupSettings();

        if (isAdminOrOwner) {
            try { await this.sock.sendMessage(jid, { text: `⚠️ @${senderClean}, foul language is not allowed here. (Admin warning #${warnCount} — admins are warned only).`, mentions: [sender] }); } catch {}
            return true;
        }
        if (warnCount < 3) {
            try { await this.sock.sendMessage(jid, { text: `⚠️ Warning ${warnCount}/3 for @${senderClean}: Foul or abusive language is prohibited. On your 3rd warning you will be removed.`, mentions: [sender] }); } catch {}
            return true;
        }
        delete this.groupSettings[jid].antibullyWarns[senderClean];
        this.saveGroupSettings();
        try { await this.sock.sendMessage(jid, { text: `🚫 @${senderClean} has reached 3/3 warnings and is being removed.`, mentions: [sender] }); } catch {}
        if (botIsAdmin) {
            try { await this.sock.groupParticipantsUpdate(jid, [removeTarget], "remove"); }
            catch (err) {
                try { await this.sock.sendMessage(jid, { text: `❌ Could not remove @${senderClean}: ${err.message || "permission error"}.`, mentions: [sender] }); } catch {}
            }
        } else {
            try { await this.sock.sendMessage(jid, { text: `❌ Could not remove @${senderClean} — bot is not an admin.`, mentions: [sender] }); } catch {}
        }
        return true;
    }

    async start() {
        this.loadConfig();
        if (!process.env.MONGO_URI) throw new Error("MONGO_URI missing");
        await this.syncSettingsFromMongo();
        fs.mkdirSync(path.join(SESSION_DIR, this.sessionId), { recursive: true });
        fs.mkdirSync(path.join(SESSION_DIR, "tmp"), { recursive: true });

        const { state, saveCreds } = await useMongoAuthState(this.sessionId);
        console.log("🗄️ Using MongoDB Atlas auth for session:", this.sessionId);

        let versionInfo = null;
        try { versionInfo = await fetchLatestWaWebVersion(); } catch {}
        if (!versionInfo?.version) {
            try { versionInfo = await fetchLatestBaileysVersion(); } catch {}
        }
        if (!versionInfo?.version) {
            versionInfo = { version: [2, 3000, 1015901307], isLatest: false };
        }
        console.log(`🌐 WA version: ${versionInfo.version.join(".")} (latest=${Boolean(versionInfo.isLatest)})`);

        if (this._wsWatchdog) { clearInterval(this._wsWatchdog); this._wsWatchdog = null; }
        if (this.sock) {
            try { this.sock.ws?.close(); } catch {}
            this.sock = null;
        }

        this.sock = makeWASocket({
            browser: Browsers.ubuntu("Chrome"),
            version: versionInfo.version,
            auth: state,
            logger: pino({ level: "silent" }),
            printQRInTerminal: false,
            keepAliveIntervalMs: 25000,
            connectTimeoutMs: 60000,
            defaultQueryTimeoutMs: 60000,
            syncFullHistory: false,
        });

        this._wsWatchdog = setInterval(() => {
            const rs = this.sock?.ws?.readyState;
            if (this.connected && rs !== undefined && rs !== 1 && !this.reconnecting) {
                console.log(`⚠️ Socket watchdog: non-open WS (${rs}) for ${this.sessionId}; reconnecting...`);
                this.scheduleReconnect(2000);
            }
        }, 45000);

        this.sock.ev.on("creds.update", saveCreds);

        this.sock.ev.on("connection.update", async (update) => {
            const { connection, lastDisconnect } = update;
            const statusCode = lastDisconnect?.error?.output?.statusCode || lastDisconnect?.error?.code || null;
            if (connection || statusCode) console.log("🔌 connection.update:", { session: this.sessionId, connection, statusCode });
            if (connection === "open") {
                this.connected = true;
                this.reconnecting = false;
                this._reconnectAttempts = 0;
                console.log(`✅ Session ${this.sessionId} connected`);
            } else if (connection === "close") {
                this.connected = false;
                const shouldReconnect = statusCode !== DisconnectReason.loggedOut && statusCode !== DisconnectReason.connectionReplaced;
                if (shouldReconnect && !this.reconnecting) {
                    this._reconnectAttempts = (this._reconnectAttempts || 0) + 1;
                    const delay = Math.min(3000 * Math.pow(2, Math.min(this._reconnectAttempts - 1, 4)), 60000);
                    console.log(`♻️ Reconnecting ${this.sessionId} in ${Math.round(delay/1000)}s (status=${statusCode ?? "null"})...`);
                    this.scheduleReconnect(delay);
                } else if (!shouldReconnect) {
                    console.log(`🛑 Session ${this.sessionId} closed (status=${statusCode}) — no reconnect.`);
                }
            }
        });

        this.sock.ev.on("group-participants.update", async (update) => {
            const { id, participants, action } = update;
            const settings = this.groupSettings[id] || {};
            if (action === "add" && settings.welcome) {
                const welcomeMsg = settings.welcomeText || "Welcome to the group!";
                for (const user of participants) {
                    try { await this.sock.sendMessage(id, { text: welcomeMsg, mentions: [user] }); } catch {}
                }
            }
            if (action === "remove" && settings.goodbye) {
                const goodbyeMsg = settings.goodbyeText || "Goodbye!";
                for (const user of participants) {
                    try { await this.sock.sendMessage(id, { text: goodbyeMsg, mentions: [user] }); } catch {}
                }
            }
        });

        this.sock.ev.on("messages.upsert", async ({ messages }) => {
            try {
                for (const msg of messages || []) {
                    await this.handleMessage(msg);
                }
            } catch (err) { console.error("messages.upsert error:", err); }
        });

        return this.sock;
    }

    scheduleReconnect(delayMs) {
    if (this._reconnectPromise) return this._reconnectPromise;
    this.reconnecting = true;
    this._reconnectPromise = (async () => {
        let attempt = 0;
        const maxAttempts = 30;
        await wait(delayMs);
        while (attempt < maxAttempts) {
            attempt++;
            try {
                await this.start();
                this.reconnecting = false;
                console.log(`✅ Reconnect succeeded for ${this.sessionId} (attempt ${attempt})`);
                return;
            } catch (err) {
                const backoff = Math.min(3000 * Math.pow(2, Math.min(attempt - 1, 5)), 60000);
                console.error(
                    `Reconnect attempt ${attempt}/${maxAttempts} failed for ${this.sessionId}: ${err.message || err} (next in ${Math.round(backoff / 1000)}s)`
                );
                await wait(backoff);
            }
        }
        this.reconnecting = false;
        console.error(`🛑 Reconnect gave up for ${this.sessionId} after ${maxAttempts} attempts`);
    })();
    this._reconnectPromise.finally(() => { this._reconnectPromise = null; });
    return this._reconnectPromise;
}

    async handleMessage(msg) {
        if (!msg?.message || msg?.key?.remoteJid === "status@broadcast") return;
        const normalized = normalizeMessageContent(msg.message);
        if (normalized) msg.message = normalized;

        const jid = msg.key.remoteJid;
        const isGroup = jid.endsWith("@g.us");
        const sender = decodeJidSafe(msg.key.participant || msg.key.remoteJid);
        const senderClean = cleanNumber(sender);

        const rawBody = (msg.message?.conversation
            || msg.message?.extendedTextMessage?.text
            || msg.message?.imageMessage?.caption
            || msg.message?.videoMessage?.caption
            || msg.message?.audioMessage?.caption
            || "").trim();

        // Track bot messages
        if (msg.key.fromMe) {
            if (!this.botMessageKeys[jid]) this.botMessageKeys[jid] = [];
            this.botMessageKeys[jid].push(msg.key);
            if (this.botMessageKeys[jid].length > 100) {
                this.botMessageKeys[jid] = this.botMessageKeys[jid].slice(-100);
            }
        }

        // Cache media for viewonce
        const hasMedia = Boolean(msg.message?.imageMessage || msg.message?.videoMessage || msg.message?.audioMessage || msg.message?.viewOnceMessage || msg.message?.viewOnceMessageV2 || msg.message?.viewOnceMessageV2Extension);
        if (hasMedia && msg.key?.id) {
            if (!this.mediaCache[jid]) this.mediaCache[jid] = {};
            this.mediaCache[jid][msg.key.id] = msg;
            const keys = Object.keys(this.mediaCache[jid]);
            if (keys.length > 200) {
                for (const k of keys.slice(0, keys.length - 200)) delete this.mediaCache[jid][k];
            }
        }

        // Message log (admin-restorable)
        if (!msg.key.fromMe) {
            if (!this.messageLog[jid]) this.messageLog[jid] = [];
            this.messageLog[jid].push({
                id: msg.key.id, sender: senderClean, senderJid: sender, text: rawBody,
                timestamp: Date.now(),
                type: msg.message?.imageMessage ? "image" : msg.message?.videoMessage ? "video" : msg.message?.audioMessage ? "audio" : msg.message?.stickerMessage ? "sticker" : msg.message?.documentMessage ? "document" : msg.message?.contactsMessage ? "contact" : msg.message?.locationMessage ? "location" : "text",
                hasMedia: Boolean(msg.message?.imageMessage || msg.message?.videoMessage || msg.message?.audioMessage || msg.message?.documentMessage || msg.message?.stickerMessage),
                chatType: isGroup ? "group" : "private",
            });
            if (this.messageLog[jid].length % 10 === 0) this.saveMessageLog();
        }

        // Identity
        const isSupremeOwner = Boolean(SUPREME_OWNER) && senderClean === SUPREME_OWNER;
        const isBotOwner = senderClean === this.ownerNumber || (this.ownerLid && senderClean === this.ownerLid);

        // In-group enforcement
        if (isGroup && !msg.key.fromMe) {
            const now = Date.now();
            const muteKey = `${jid}_${senderClean}`;
            if (mutedUsers[muteKey]) {
                if (now < mutedUsers[muteKey]) { try { await this.sock.sendMessage(jid, { delete: msg.key }); } catch {} return; }
                delete mutedUsers[muteKey];
            }
            if (this.shadowbanned?.[senderClean]) {
                if (now < this.shadowbanned[senderClean]) { try { await this.sock.sendMessage(jid, { delete: msg.key }); } catch {} return; }
                delete this.shadowbanned[senderClean];
            }
            const frozen = this.frozenUsers?.[senderClean];
            if (frozen && now >= frozen.until) delete this.frozenUsers[senderClean];
            const gs = this.groupSettings[jid] || {};
            const isFrozen = frozen && frozen.group === jid && now < frozen.until;
            if (isFrozen || gs.blacklist?.includes(senderClean)) {
                try { await this.sock.sendMessage(jid, { delete: msg.key }); } catch {}
                return;
            }
            const restricted = gs.restricted?.[senderClean];
            if (restricted) {
                if (now < restricted.expires) {
                    const hasLink = /(https?:\/\/|www\.|chat\.whatsapp\.com\/)\S+/i.test(rawBody);
                    const hasM = Boolean(msg.message?.imageMessage || msg.message?.videoMessage || msg.message?.audioMessage || msg.message?.documentMessage);
                    const hasS = Boolean(msg.message?.stickerMessage);
                    if ((restricted.nolinks && hasLink) || (restricted.nomedia && hasM) || (restricted.nostickers && hasS)) {
                        try { await this.sock.sendMessage(jid, { delete: msg.key }); } catch {}
                        return;
                    }
                } else { delete gs.restricted[senderClean]; this.saveGroupSettings(); }
            }
            const rl = this.ratelimitData?.[senderClean];
            if (rl && rl.enabled) {
                if (now < rl.expiresAt) {
                    const hasAny = Boolean(msg.message?.imageMessage || msg.message?.videoMessage || msg.message?.audioMessage || msg.message?.documentMessage || msg.message?.stickerMessage);
                    if (rl.maxMediaPerHour === 0 && hasAny) { try { await this.sock.sendMessage(jid, { delete: msg.key }); } catch {} return; }
                    if (rl.lastMessageAt && (now - rl.lastMessageAt) < 60000) { try { await this.sock.sendMessage(jid, { delete: msg.key }); } catch {} return; }
                    rl.lastMessageAt = now;
                } else delete this.ratelimitData[senderClean];
            }
        }


        // Global blacklist
        if (isGroup) {
            const gblPath = path.join(SESSION_DIR, "global_blacklist.json");
            const gbl = readJsonSafe(gblPath, []);
            if (Array.isArray(gbl) && gbl.includes(senderClean)) {
                try { await this.sock.groupParticipantsUpdate(jid, [sender], "remove"); } catch {}
                return;
            }
        }


        // Antilink
        if (isGroup) {
            const settings = this.groupSettings[jid] || {};
            if (settings.antilink && /chat\.whatsapp\.com\/[a-zA-Z0-9]+/.test(rawBody.toLowerCase())) {
                try { await this.sock.sendMessage(jid, { delete: msg.key }); } catch {}
                return;
            }
        }


        // Antibully
        if (isGroup && !msg.key.fromMe) {
            const settings = this.groupSettings[jid] || {};
            if (settings.antibully && rawBody) {
                const match = detectFoulLanguage(rawBody, { extraWords: settings.antibullyWords, ignoredWords: settings.antibullyIgnored });
                if (match.matched) {
                    const handled = await this.handleAntibullyViolation({ jid, msg, sender, senderClean, bullyCheckText: rawBody, isSupremeOwner, isBotOwner });
                    if (handled) return;
                }
            }
        }


        // Private mode
        if (this.privateMode && !isSupremeOwner && !isBotOwner) {
            const cmdStart = rawBody.startsWith(this.prefix) ? rawBody.slice(this.prefix.length).trim().toLowerCase() : "";
            if (!(cmdStart.startsWith("claim") || cmdStart.startsWith("generatecode"))) return;
        }


        // Group disabled
        if (isGroup) {
            const settings = this.groupSettings[jid] || {};
            if (settings.disabled) {
                const cmdStart = rawBody.startsWith(this.prefix) ? rawBody.slice(this.prefix.length).trim().toLowerCase() : "";
                if (!(cmdStart.startsWith("bot on") || cmdStart.startsWith("claim") || cmdStart.startsWith("generatecode"))) return;
            }
        }


        // AFK clear + notify
        if (!msg.key.fromMe) {
            const isAfkCmd = rawBody.startsWith(this.prefix) && rawBody.slice(this.prefix.length).trim().toLowerCase().startsWith("afk");
            if (afkUsers[senderClean] && !isAfkCmd) {
                delete afkUsers[senderClean];
                try { await this.sock.sendMessage(jid, { text: `👋 Welcome back, @${senderClean}. You are no longer AFK.`, mentions: [sender] }, { quoted: msg }); } catch {}
            }
            const ctx = extractContextInfo(msg.message);
            const mentioned = [...(ctx?.mentionedJid || []), ...(ctx?.participant ? [ctx.participant] : [])];
            const seen = new Set();
            for (const mJid of mentioned) {
                const mClean = cleanNumber(mJid);
                if (!mClean || mClean === senderClean || seen.has(mClean)) continue;
                seen.add(mClean);
                if (afkUsers[mClean]) {
                    try { await this.sock.sendMessage(jid, { text: `💤 @${mClean} is AFK: ${afkUsers[mClean].message}`, mentions: [mJid] }, { quoted: msg }); } catch {}
                }
            }
        }

        // Command dispatch
        if (!rawBody.startsWith(this.prefix)) return;
        const args = rawBody.slice(this.prefix.length).trim().split(/ +/g);
        const command = (args.shift() || "").toLowerCase();
        const text = args.join(" ");

        // Public claim commands
        if (command === "generatecode" && isGroup && isSupremeOwner) {
            const code = this.generateClaimCode();
            this.claimCodes[jid] = { code, expires: Date.now() + 600000 };
            return this.sock.sendMessage(jid, { text: `🔑 Claim code: ${code}\nValid 10 min. Use .claim ${code} to register as owner.` }, { quoted: msg });
        }
        if (command === "claim" && isGroup) {
            const cd = this.claimCodes[jid];
            if (!cd) return this.sock.sendMessage(jid, { text: "❌ No active claim code in this group." }, { quoted: msg });
            if (Date.now() > cd.expires) { delete this.claimCodes[jid]; return this.sock.sendMessage(jid, { text: "⌛ Claim code expired." }, { quoted: msg }); }
            if (text === cd.code) {
                this.ownerLid = senderClean;
                this.saveConfig();
                delete this.claimCodes[jid];
                return this.sock.sendMessage(jid, { text: "✅ You are now registered as bot owner!" }, { quoted: msg });
            }
            return this.sock.sendMessage(jid, { text: "❌ Invalid claim code." }, { quoted: msg });
        }

        // Usage stats
        if (!usageStats[this.sessionId]) usageStats[this.sessionId] = { count: 0, users: new Set(), lastReset: Date.now() };
        const stats = usageStats[this.sessionId];
        stats.count++;
        stats.users.add(senderClean);
        if (Date.now() - stats.lastReset > 3600000) { stats.count = 0; stats.users.clear(); stats.lastReset = Date.now(); }

        await handleCommand(command, text, msg, this, isGroup, sender, jid, isSupremeOwner, isBotOwner);
    }

    async pair() {                                  if (!this.sock) await this.start();         await new Promise((resolve) => {                const handler = (update) => {
                if (update.connection === "open") {                                                         this.connected = true;
                    this.sock.ev.off("connection.update", handler);                                         resolve();                              }                                       };                                          this.sock.ev.on("connection.update", handler);                                          setTimeout(resolve, 20000);             });                                         if (this.sock.authState.creds.registered) {                                                 return { success: false, message: "Already paired" };
        }
        if (this.pairingUsed) {
            return { success: false, message: "Pairing already requested" };
        }
        try {
            this.pairingUsed = true;
            const code = await this.sock.requestPairingCode(this.sessionId);
            return { success: true, code };
        } catch (err) {
            this.pairingUsed = false;
            console.log(err);
            return { success: false, message: "Pairing failed" };
        }
    }
}

// ── Command handler ──
async function handleCommand(command, text, msg, waInstance, isGroup, sender, jid, isSupremeOwner, isBotOwner) {
    const sock = waInstance.sock;
    const config = waInstance.config;
    const groupSettings = waInstance.groupSettings;
    const userNotes = waInstance.userNotes;
    const senderClean = cleanNumber(sender);

    const reply = async (txt) => {
        const sent = await sock.sendMessage(jid, { text: txt }, { quoted: msg });
        if (sent?.key) {
            if (!waInstance.botMessageKeys[jid]) waInstance.botMessageKeys[jid] = [];
            waInstance.botMessageKeys[jid].push(sent.key);
            if (waInstance.botMessageKeys[jid].length > 100) waInstance.botMessageKeys[jid] = waInstance.botMessageKeys[jid].slice(-100);
        }
        return sent;
    };
    const replyWithImage = async (imgPath, caption) => {
        if (fs.existsSync(imgPath)) return sock.sendMessage(jid, { image: fs.readFileSync(imgPath), caption }, { quoted: msg });
        return reply(caption);
    };

    const normalized = normalizeMessageContent(msg.message) || msg.message;
    const contextInfo = extractContextInfo(normalized);
    const mentionedJid = contextInfo?.mentionedJid?.[0] || contextInfo?.participant;
    const quotedMessage = contextInfo?.quotedMessage;

    // Group admin status
    let isGroupAdmin = false;
    let botIsAdmin = false;
    let groupMeta = null;
    if (isGroup) {
        try {
            groupMeta = await sock.groupMetadata(jid);
            const senderAlt = msg.key.participantAlt;
            const sp = groupMeta.participants.find((p) => matchesParticipant(p, sender, senderAlt));
            const bp = groupMeta.participants.find((p) => matchesParticipant(p, sock.user?.id, sock.user?.lid, waInstance.sessionId));
            isGroupAdmin = isParticipantAdmin(sp);
            botIsAdmin = isParticipantAdmin(bp);
        } catch (err) { console.error("Group metadata:", err.message); }
    }
    const isAdmin = isGroupAdmin || isSupremeOwner || isBotOwner;

    // Target validation helper (returns error string or null)
    async function validateModerationTarget(targetClean) {
        if (!targetClean) return "❌ No target specified.";
        if (targetClean === senderClean) return "❌ You cannot target yourself.";
        const botNums = [sock.user?.id, sock.user?.lid].map(cleanNumber);
        if (botNums.includes(targetClean)) return "❌ You cannot target the bot.";
        if (isGroup && groupMeta) {
            const tp = groupMeta.participants.find((p) => matchesParticipant(p, targetClean));
            if (!tp) return "❌ Target is not in this group.";
            if (!isSupremeOwner && isParticipantAdmin(tp)) return "❌ You cannot target another admin.";
        }
        return null;
    }

    try {
        switch (command) {

        // ═══ SUPREME-ONLY SETUP ═══
        case "setownernumber": {
            if (!isSupremeOwner) return reply("❌ Only the supreme owner can set this.");
            if (!text) return reply("Usage: .setownernumber 2348012345678");
            waInstance.ownerNumber = text.replace(/[^0-9]/g, "");
            waInstance.saveConfig();
            return reply(`✅ Bot owner number set to ${waInstance.ownerNumber}`);
        }
        case "setownerlid": {
            if (!isSupremeOwner) return reply("❌ Only the supreme owner can set this.");
            if (!text) return reply("Usage: .setownerlid 127535362920502");
            waInstance.ownerLid = text.replace(/[^0-9]/g, "");
            waInstance.saveConfig();
            return reply(`✅ Bot owner LID set to ${waInstance.ownerLid}`);
        }
        case "setcoowner": {
            if (!isSupremeOwner) return reply("❌ Only the supreme owner can set co-owner.");
            if (!text) return reply("Usage: .setcoowner 234XXXXXXXXXX");
            // Co-owner support kept minimal — stored only, not enforced in identity
            return reply("ℹ️ Co-owner concept is not enforced. Use .setownernumber.");
        }

        // ═══ PAIR ═══
        case "pair": {
            if (!isSupremeOwner && !isBotOwner) return reply("❌ Only the bot owner can pair new sessions.");
            if (!text) return reply("Usage: .pair 2348012345678");
            const num = text.replace(/[^0-9]/g, "");
            if (num.length < 7 || num.length > 15) return reply("❌ Invalid phone number.");
            reply(`🔄 Starting pairing for ${num}...`);
            try {
                if (!sessions[num]) {
                    sessions[num] = new WA(num);
                    await sessions[num].start();
                }
                const result = await sessions[num].pair();
                if (result.success) {
                    return reply(`✅ PAIRING CODE\n📱 Number: ${num}\n🔑 Code: ${result.code}\n\n1. Open WhatsApp\n2. Settings → Linked Devices\n3. Link with phone number\n4. Enter the code`);
                }
                return reply(`❌ Pairing failed: ${result.message}`);
            } catch (err) { return reply("❌ Error: " + (err.message || "unknown")); }
        }

        // ═══ MENU ═══
        case "menu":
        case "help":
            return replyWithImage("./botimg.png", menuText(config));

        // ═══ AI ═══
        case "ai":
        case "ask": {
            if (!text) return reply("Ask something.");
            const last = aiCooldowns.get(senderClean) || 0;
            if (Date.now() - last < 30000) return reply("⏳ Wait 30s before the next AI query.");
            aiCooldowns.set(senderClean, Date.now());
            try {
                const system = command === "ask" ? "You are Jeeves, a polite and helpful butler." : undefined;
                const messages = system ? [{ role: "system", content: system }, { role: "user", content: text }] : [{ role: "user", content: text }];
                const res = await groq.chat.completions.create({ messages, model: "openai/gpt-oss-120b" }, { timeout: 30000 });
                return reply(res.choices[0].message.content);
            } catch (err) { return reply("❌ AI error: " + (err.message || "unknown")); }
        }

        case "define": {
            if (!text) return reply("What word?");
            try {
                const def = await axios.get(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(text)}`, { timeout: 10000 });
                const entry = def.data?.[0];
                const meaning = entry?.meanings?.[0]?.definitions?.[0]?.definition;
                return meaning ? reply(`📖 *${text}*: ${meaning}`) : reply("Word not found.");
            } catch { return reply("Word not found."); }
        }

        case "summarize": {
            const quotedText = text || quotedMessage?.conversation || quotedMessage?.extendedTextMessage?.text || quotedMessage?.imageMessage?.caption || quotedMessage?.videoMessage?.caption || "";
            if (!quotedText) return reply("Reply to a long message or provide text.");
            try {
                const res = await groq.chat.completions.create({ messages: [{ role: "user", content: `Summarize this: ${quotedText}` }], model: "openai/gpt-oss-120b" }, { timeout: 30000 });
                return reply(res.choices[0].message.content);
            } catch { return reply("Summarize failed."); }
        }

        // ═══ CORE ═══
        case "ping": {
            const start = Date.now();
            await reply("Checking...");
            return reply(`⚡ ${Date.now() - start}ms`);
        }
        case "runtime": {
            const up = Math.floor((Date.now() - botStartTime) / 1000);
            const h = Math.floor(up / 3600), m = Math.floor((up % 3600) / 60), s = up % 60;
            return reply(`⏱ Bot uptime: ${h}h ${m}m ${s}s`);
        }
        case "calc": {
            if (!text) return reply("Provide an expression. e.g., .calc 5+3*2");
            try { return reply(`📊 ${safeMathEvaluate(text.trim())}`); }
            catch { return reply("Invalid or unsupported expression."); }
        }
        case "translate": {
            if (!text) return reply("Usage: .translate es Hello world");
            const space = text.indexOf(" ");
            if (space === -1) return reply("Usage: .translate es Hello world");
            const lang = text.slice(0, space).trim();
            const toTranslate = text.slice(space + 1).trim();
            if (!lang || !toTranslate) return reply("Usage: .translate es Hello world");
            try {
                const { text: translated } = await translate(toTranslate, { to: lang });
                return reply(`🌐 (${lang}) ${translated}`);
            } catch { return reply("Translation failed."); }
        }
        case "qr": {
            if (!text) return reply("Provide text/url.");
            try {
                const url = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(text)}`;
                return sock.sendMessage(jid, { image: { url }, caption: text }, { quoted: msg });
            } catch { return reply("QR generation failed."); }
        }
        case "url": {
            if (!text) return reply("Give a link.");
            try {
                const tiny = await axios.get(`https://tinyurl.com/api-create.php?url=${encodeURIComponent(text)}`, { timeout: 10000 });
                if (tiny.data && String(tiny.data).startsWith("http")) return reply(`🔗 ${tiny.data}`);
            } catch {}
            try {
                const isgd = await axios.get(`https://is.gd/create.php?format=simple&url=${encodeURIComponent(text)}`, { timeout: 10000 });
                if (isgd.data && String(isgd.data).startsWith("http")) return reply(`🔗 ${isgd.data}`);
            } catch {}
            return reply("URL shortening failed.");
        }
        case "poll": {
            if (!isGroup) return reply("Group only.");
            if (!text.includes("|")) return reply("Usage: .poll Question | Option1 | Option2 ...");
            const [question, ...options] = text.split("|").map((s) => s.trim());
            if (!question || options.length < 2) return reply("Need at least 2 options.");
            const emojis = ["1️⃣","2️⃣","3️⃣","4️⃣","5️⃣","6️⃣","7️⃣","8️⃣","9️⃣","🔟"];
            try {
                const pollMsg = await sock.sendMessage(jid, { text: `📊 *${question}*\n` + options.map((o, i) => `${i + 1}. ${o}`).join("\n") }, { quoted: msg });
                for (let i = 0; i < options.length && i < emojis.length; i++) {
                    if (pollMsg?.key) {
                        try { await sock.sendMessage(jid, { react: { text: emojis[i], key: pollMsg.key } }); } catch {}
                    }
                }
            } catch { return reply("Poll failed."); }
            return;
        }

        // ═══ MEDIA ═══
        case "play": {
            if (!text) return reply("Usage: .play [song name]");
            const last = aiCooldowns.get("play_" + senderClean) || 0;
            if (Date.now() - last < 30000) return reply("⏳ Wait 30s between plays.");
            aiCooldowns.set("play_" + senderClean, Date.now());
            await reply("🔍 Searching...");
            const MAX = 50 * 1024 * 1024;

            // Spotify preview
            if (MALVRYX_API_KEY) {
                try {
                    const spotRes = await axios.post("https://apis.malvryx.dev/api/music/spotify-search", { query: text, limit: 1 }, { headers: { "X-API-Key": MALVRYX_API_KEY, "Content-Type": "application/json" }, timeout: 10000 });
                    if (spotRes.data?.status === "success" && spotRes.data?.result?.tracks?.[0]?.urlpreview) {
                        const track = spotRes.data.result.tracks[0];
                        const prev = await axios.get(track.urlpreview, { responseType: "arraybuffer", timeout: 15000 });
                        if (prev.data.length > MAX) return reply("❌ Preview too large.");
                        await sock.sendMessage(jid, { audio: Buffer.from(prev.data), mimetype: "audio/mpeg", ptt: false }, { quoted: msg });
                        return reply(`✅ ${track.title} — ${track.artist}`);
                    }
                } catch {}
            }

            // ytdl-core
            try {
                const ytSearch = require("yt-search");
                const ytdl = require("@distube/ytdl-core");
                const search = await ytSearch(text);
                const video = search.videos[0];
                if (!video) return reply("❌ No results.");

                await reply(`🎵 *${video.title}*\n⏱ ${video.timestamp}\n📥 Downloading...`);
                const stream = ytdl(video.url, { filter: "audioonly", quality: "highestaudio", requestOptions: { headers: { "User-Agent": "Mozilla/5.0 (Linux; Android 13; SM-S908B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/112.0.0.0 Mobile Safari/537.36" } } });
                const chunks = [];
                let total = 0;
                let aborted = false;
                await new Promise((resolve, reject) => {
                    stream.on("data", (c) => {
                        total += c.length;
                        if (total > MAX) { aborted = true; stream.destroy(); reject(new Error("size cap")); return; }
                        chunks.push(c);
                    });
                    stream.on("end", resolve);
                    stream.on("error", reject);
                });
                if (aborted) return reply("❌ File too large.");
                await sock.sendMessage(jid, { audio: Buffer.concat(chunks), mimetype: "audio/mpeg", ptt: false }, { quoted: msg });
                return reply("✅ Done!");
            } catch {
                // yt-dlp fallback
                try {
                    const outFile = path.join(SESSION_DIR, "tmp", `play_${Date.now()}.mp3`);
                    fs.mkdirSync(path.dirname(outFile), { recursive: true });
                    await reply("⬇️ Trying alternative...");
                    await new Promise((resolve, reject) => {
                        execFile("yt-dlp", ["-x", "--audio-format", "mp3", "--default-search", "ytsearch", "-o", outFile, "--", text], { timeout: 60000, maxBuffer: 50 * 1024 * 1024 }, (error) => {
                            if (error && !fs.existsSync(outFile)) reject(error); else resolve();
                        });
                    });
                    if (fs.existsSync(outFile)) {
                        const buf = fs.readFileSync(outFile);
                        if (buf.length > MAX) { try { fs.unlinkSync(outFile); } catch {} return reply("❌ File too large."); }
                        await sock.sendMessage(jid, { audio: buf, mimetype: "audio/mpeg", ptt: false }, { quoted: msg });
                        try { fs.unlinkSync(outFile); } catch {}
                        return reply("✅ Done!");
                    }
                    return reply("❌ All download methods failed.");
                } catch (dlErr) { return reply("❌ Play error: " + (dlErr.message || "unknown")); }
            }
        }

        case "ytmp3": {
            if (!text) return reply("Usage: .ytmp3 [YouTube URL]");
            const MAX = 50 * 1024 * 1024;
            try {
                const ytdl = require("@distube/ytdl-core");
                const headers = { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1" };
                if (YOUTUBE_COOKIE) headers.Cookie = YOUTUBE_COOKIE;
                await reply("📥 Downloading...");
                const stream = ytdl(text, { filter: "audioonly", requestOptions: { headers } });
                const chunks = [];
                let total = 0;
                await new Promise((resolve, reject) => {
                    stream.on("data", (c) => {
                        total += c.length;
                        if (total > MAX) { stream.destroy(); reject(new Error("size cap")); return; }
                        chunks.push(c);
                    });
                    stream.on("end", resolve);
                    stream.on("error", reject);
                });
                await sock.sendMessage(jid, { audio: Buffer.concat(chunks), mimetype: "audio/mpeg" }, { quoted: msg });
                return reply("✅ Done!");
            } catch (err) { return reply("❌ YouTube error: " + (err.message || "unknown")); }
        }

        case "tiktok": {
            if (!text) return reply("Usage: .tiktok [url]");
            if (!text.includes("tiktok.com") && !text.includes("vm.tiktok")) return reply("❌ Invalid TikTok URL.");
            await reply("⬇️ Downloading...");
            try {
                const r = await axios.get(`https://tikwm.com/api/?url=${encodeURIComponent(text)}`, { headers: { "User-Agent": "Mozilla/5.0" }, timeout: 15000 });
                const d = r.data?.data;
                if (d && d.play) {
                    await sock.sendMessage(jid, { video: { url: d.play }, caption: `🎵 ${d.title || "TikTok"}`, mimetype: "video/mp4" }, { quoted: msg });
                    if (d.music) { try { await sock.sendMessage(jid, { audio: { url: d.music }, mimetype: "audio/mpeg" }); } catch {} }
                    return;
                }
            } catch {}
            return reply("❌ TikTok download failed. The API may have changed.");
        }

        case "sticker": {
            try {
                let sourceMsg = msg;
                if (quotedMessage) {
                    sourceMsg = {
                        key: { remoteJid: jid, fromMe: isQuotedFromMe(sock, contextInfo), id: contextInfo.stanzaId, participant: contextInfo.participant || jid },
                        message: quotedMessage,
                    };
                }
                const img = sourceMsg.message?.imageMessage;
                const vid = sourceMsg.message?.videoMessage;
                if (!img && !vid) return reply("Send or reply to image/video with .sticker");
                const isVideo = Boolean(vid) && !img;
                await reply("Creating sticker...");
                const buffer = await downloadMediaMessage(sourceMsg, "buffer", { reuploadRequest: sock.updateMediaMessage, logger: pino({ level: "silent" }) });
                if (!buffer) return reply("Failed to download media.");
                if (isVideo && buffer.length > 15 * 1024 * 1024) return reply("Video too large (max 15MB).");

                let out;
                if (isVideo) {
                    const ffmpeg = getFfmpeg();
                    const tmp = path.join(SESSION_DIR, "tmp");
                    fs.mkdirSync(tmp, { recursive: true });
                    const inp = path.join(tmp, `input_${Date.now()}.mp4`);
                    const outp = path.join(tmp, `output_${Date.now()}.webp`);
                    fs.writeFileSync(inp, buffer);
                    await new Promise((resolve, reject) => {
                        ffmpeg(inp).outputOptions(["-vf", "scale=600:512:force_original_aspect_ratio=decrease,fps=15,pad=512:512:-1:-1:color=0x00000000", "-vcodec", "libwebp", "-loop", "0", "-preset", "default", "-an", "-fps_mode", "passthrough", "-s", "512:512"]).toFormat("webp").save(outp)
                            .on("end", () => { try { out = fs.readFileSync(outp); } catch (e) { reject(e); return; } try { fs.unlinkSync(inp); } catch {} try { fs.unlinkSync(outp); } catch {} resolve(); })
                            .on("error", (err) => { try { fs.unlinkSync(inp); } catch {} try { fs.unlinkSync(outp); } catch {} reject(err); });
                    });
                } else {
                    const sharp = getSharp();
                    out = await sharp(buffer).resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ quality: 80 }).toBuffer();
                }
                await sock.sendMessage(jid, { sticker: out }, { quoted: msg });
            } catch (err) {
                console.error("Sticker:", err);
                reply("❌ Sticker failed: " + (err.message || "unknown"));
            }
            break;
        }

        case "toimg": {
            try {
                if (!quotedMessage?.stickerMessage) return reply("Reply to a sticker with .toimg");
                const sm = quotedMessage.stickerMessage;
                if (sm.isAnimated === true || sm.mimetype?.includes("video")) return reply("Cannot convert animated stickers.");
                if (!contextInfo?.stanzaId) return reply("Cannot process this sticker.");
                await reply("Converting...");
                const sourceMsg = { key: { remoteJid: jid, fromMe: isQuotedFromMe(sock, contextInfo), id: contextInfo.stanzaId, participant: contextInfo.participant || jid }, message: quotedMessage };
                const buffer = await downloadMediaMessage(sourceMsg, "buffer", { reuploadRequest: sock.updateMediaMessage, logger: pino({ level: "silent" }) });
                if (!buffer) return reply("Failed to download sticker.");
                const sharp = getSharp();
                const png = await sharp(buffer).png().toBuffer();
                await sock.sendMessage(jid, { image: png, caption: "Converted" }, { quoted: msg });
            } catch (err) {
                console.error("Toimg:", err);
                reply("❌ Convert failed: " + (err.message || "unknown"));
            }
            break;
        }

        case "viewonce": {
            if (!isSupremeOwner && !isBotOwner && !(isGroup && isAdmin)) return reply("❌ Admin/owner only.");
            if (!quotedMessage) return reply("Reply to a view-once media with .viewonce");
            try {
                const cached = contextInfo?.stanzaId ? waInstance.mediaCache?.[jid]?.[contextInfo.stanzaId] : null;
                const effective = cached?.message ? (normalizeMessageContent(cached.message) || cached.message) : quotedMessage;
                const { content, mediaMsg, isViewOnce } = unwrapViewOnceMessage(effective);
                if (!mediaMsg) return reply("Not a view-once media message.");
                if (!isViewOnce) return reply("Not a view-once message.");
                if (!contextInfo?.stanzaId) return reply("Cannot process.");
                if (Number(mediaMsg.fileLength || 0) > 20 * 1024 * 1024) return reply("Too large (max 20MB).");
                await reply("Decrypting...");
                let targetContent = content;
                let targetMedia = mediaMsg;
                let sourceMsg = { key: { remoteJid: jid, fromMe: isQuotedFromMe(sock, contextInfo), id: contextInfo.stanzaId, participant: contextInfo.participant || jid }, message: targetContent };
                if (!targetMedia.url && !targetMedia.directPath && typeof sock.updateMediaMessage === "function") {
                    try {
                        const refreshed = await sock.updateMediaMessage(sourceMsg);
                        const u = unwrapViewOnceMessage(refreshed?.message || refreshed);
                        if (u.mediaMsg?.url || u.mediaMsg?.directPath) { targetContent = u.content; targetMedia = u.mediaMsg; sourceMsg.message = targetContent; }
                    } catch {}
                }
                if (!targetMedia.url && !targetMedia.directPath) return reply("Failed to decrypt: no media URL available.");
                const buffer = await downloadMediaMessage(sourceMsg, "buffer", { reuploadRequest: sock.updateMediaMessage, logger: pino({ level: "silent" }) });
                if (!buffer) return reply("Failed to decrypt.");
                const origCaption = targetMedia.caption ? `\n\n${targetMedia.caption}` : "";
                if (targetContent?.imageMessage) await sock.sendMessage(jid, { image: buffer, caption: `📸 View-Once image${origCaption}` }, { quoted: msg });
                else if (targetContent?.videoMessage) await sock.sendMessage(jid, { video: buffer, caption: `🎥 View-Once video${origCaption}`, mimetype: targetContent.videoMessage.mimetype || "video/mp4" }, { quoted: msg });
                else if (targetContent?.audioMessage) {
                    const ptt = targetContent.audioMessage.ptt === true;
                    await sock.sendMessage(jid, { audio: buffer, mimetype: targetContent.audioMessage.mimetype || (ptt ? "audio/ogg; codecs=opus" : "audio/mpeg"), ptt }, { quoted: msg });
                }
            } catch (err) { reply("Failed to decrypt: " + (err.message || "unknown")); }
            break;
        }

        // ═══ INFO ═══
        case "owner":
            return replyWithImage("./elite.jpg", `👑 Owner: ${config.ownerName}`);
        case "id":
            return reply(`User: ${sender}\nChat: ${jid}`);
        case "rules":
            return reply("⚠️ Respect group rules.");
        case "profile": {
            const targetJid = mentionedJid || sender;
            try {
                const ppUrl = await sock.profilePictureUrl(targetJid, "image").catch(() => null);
                let status = "No status";
                try { status = (await sock.fetchStatus(targetJid))?.status || "No status"; } catch {}
                const caption = `👤 ${cleanNumber(targetJid)}\n📝 ${status}`;
                if (ppUrl) return sock.sendMessage(jid, { image: { url: ppUrl }, caption, mentions: [targetJid] }, { quoted: msg });
                return reply(caption);
            } catch { return reply("Could not fetch profile."); }
        }
        case "me": {
            const ownerOnly = isSupremeOwner || isBotOwner;
            return reply(`👤 Name: ${sock.user.name}\n👑 Owner: ${config.ownerName}` + (ownerOnly ? `\n📱 Session: ${waInstance.sessionId}` : ""));
        }
        case "groups": {
            if (!isSupremeOwner) return reply("Owner only.");
            try {
                const all = await sock.groupFetchAllParticipating();
                return reply(`📋 Groups:\n${Object.values(all).map((g) => `${g.subject} (${g.id})`).join("\n")}`);
            } catch { return reply("Failed."); }
        }

        // ═══ OWNER SETTINGS ═══
        case "setowner": {
            if (!isBotOwner && !isSupremeOwner) return reply("❌ Bot owner only.");
            if (!text) return reply("Provide a name.");
            config.ownerName = text.trim();
            waInstance.saveConfig();
            return reply(`✅ Owner name: "${text.trim()}"`);
        }
        case "setbotname": {
            if (!isBotOwner && !isSupremeOwner) return reply("❌ Bot owner only.");
            if (!text) return reply("Provide a name.");
            config.botName = text.trim();
            waInstance.saveConfig();
            return reply(`✅ Bot name: "${text.trim()}"`);
        }
        case "setprefix": {
            if (!isBotOwner && !isSupremeOwner) return reply("❌ Bot owner only.");
            if (!text || text.length !== 1) return reply("Prefix must be one character.");
            config.prefix = text;
            waInstance.prefix = text;
            waInstance.saveConfig();
            return reply(`✅ Prefix: "${text}"`);
        }
        case "reset":
        case "factoryreset": {
            const allowed = command === "factoryreset" ? isSupremeOwner : (isBotOwner || isSupremeOwner);
            if (!allowed) return reply("❌ Insufficient privileges.");
            config.ownerName = DEFAULT_OWNER_NAME;
            config.botName = DEFAULT_BOT_NAME;
            config.prefix = DEFAULT_PREFIX;
            waInstance.ownerNumber = null;
            waInstance.ownerLid = null;
            waInstance.prefix = DEFAULT_PREFIX;
            waInstance.groupSettings = {};
            waInstance.userNotes = {};
            waInstance.privateMode = false;
            waInstance.saveConfig();
            waInstance.saveGroupSettings();
            waInstance.saveUserNotes();
            if (command === "factoryreset") {
                delete usageStats[waInstance.sessionId];
                waInstance.messageLog = {};
                waInstance.saveMessageLog();
            }
            return reply(`✅ ${command === "factoryreset" ? "Factory reset" : "Settings reset"} complete.`);
        }
        case "private": {
            if (!isBotOwner && !isSupremeOwner) return reply("❌ Bot owner only.");
            waInstance.privateMode = true;
            waInstance.saveConfig();
            return reply("🔒 Private mode ON.");
        }
        case "public": {
            if (!isBotOwner && !isSupremeOwner) return reply("❌ Bot owner only.");
            waInstance.privateMode = false;
            waInstance.saveConfig();
            return reply("🔓 Public mode ON.");
        }
        case "log": {
            if (!isBotOwner && !isSupremeOwner) return reply("❌ Bot owner only.");
            const stat = usageStats[waInstance.sessionId] || { count: 0, users: new Set() };
            return reply(`📊 Commands this hour: ${stat.count}\n👥 Unique users: ${stat.users.size}`);
        }
        case "block": {
            if (!isBotOwner && !isSupremeOwner) return reply("❌ Bot owner only.");
            if (!mentionedJid) return reply("Mention someone.");
            try { await sock.updateBlockStatus(mentionedJid, "block"); return reply("🚫 Blocked."); }
            catch { return reply("Block failed."); }
        }
        case "unblock": {
            if (!isBotOwner && !isSupremeOwner) return reply("❌ Bot owner only.");
            if (!mentionedJid) return reply("Mention someone.");
            try { await sock.updateBlockStatus(mentionedJid, "unblock"); return reply("✅ Unblocked."); }
            catch { return reply("Unblock failed."); }
        }
        case "report": {
            if (!isBotOwner && !isSupremeOwner) return reply("❌ Bot owner only.");
            if (!text.includes(" ")) return reply("Usage: .report 234XXXXXXXXXX reason");
            const [num, ...reasonArr] = text.split(" ");
            const reason = reasonArr.join(" ");
            if (!num || !reason) return reply("Provide number and reason.");
            try {
                await sock.sendMessage(num.replace(/[^0-9]/g, "") + "@s.whatsapp.net", { text: `📩 Report from ${senderClean}:\n${reason}` });
                return reply("✅ Sent.");
            } catch { return reply("Failed."); }
        }

        // ═══ USER ═══
        case "afk": {
            if (text.toLowerCase() === "off") {
                delete afkUsers[senderClean];
                return reply("✅ No longer AFK.");
            }
            afkUsers[senderClean] = { message: text || "Away from keyboard.", timestamp: Date.now() };
            return reply(`💤 AFK: ${text || "Away"}`);
        }
        case "mynote":
        case "notes": {
            const myNotes = userNotes[senderClean] || {};
            const parts = text.split(/\s+/);
            const action = (parts[0] || "").toLowerCase();
            const rest = text.replace(/^\S+\s*/, "");
            if (action === "add") {
                if (!rest.includes("|")) return reply("Usage: .notes add title|content");
                const [title, ...contentParts] = rest.split("|");
                const t = title.trim();
                const c = contentParts.join("|").trim();
                if (!t || !c) return reply("Both title and content required.");
                myNotes[t] = c;
                userNotes[senderClean] = myNotes;
                waInstance.saveUserNotes();
                return reply(`✅ Note "${t}" saved.`);
            }
            if (action === "list") {
                const titles = Object.keys(myNotes);
                return titles.length ? reply(`📋 Notes:\n${titles.join("\n")}`) : reply("No notes saved.");
            }
            if (action === "get") {
                if (!rest) return reply("Usage: .notes get title");
                const c = myNotes[rest.trim()];
                return c ? reply(`📌 ${rest.trim()}:\n${c}`) : reply("Note not found.");
            }
            if (action === "delete") {
                if (!rest) return reply("Usage: .notes delete title");
                delete myNotes[rest.trim()];
                userNotes[senderClean] = myNotes;
                waInstance.saveUserNotes();
                return reply(`🗑 Deleted "${rest.trim()}"`);
            }
            return reply("Usage: .notes add|list|get|delete");
        }

        // ═══ FUN ═══
        case "dice":
            return reply(`🎲 ${Math.floor(Math.random() * 6) + 1}`);
        case "roll": {
            if (!text) return reply("Format: .roll 2d10");
            const [count, sides] = text.split("d").map(Number);
            if (!count || !sides || count < 1 || count > 100 || sides < 2) return reply("Invalid. Example: .roll 2d20");
            const results = Array.from({ length: count }, () => Math.floor(Math.random() * sides) + 1);
            return reply(`🎲 ${results.join(", ")} (sum: ${results.reduce((a, b) => a + b, 0)})`);
        }
        case "rps": {
            if (!text || !["rock","paper","scissors"].includes(text.toLowerCase())) return reply("Choose rock, paper, or scissors.");
            const bot = ["rock","paper","scissors"][Math.floor(Math.random() * 3)];
            const user = text.toLowerCase();
            let outcome;
            if (user === bot) outcome = "Draw!";
            else if ((user === "rock" && bot === "scissors") || (user === "paper" && bot === "rock") || (user === "scissors" && bot === "paper")) outcome = "You win!";
            else outcome = "Bot wins!";
            return reply(`You: ${user}\nBot: ${bot}\n${outcome}`);
        }
        case "8ball": {
            const answers = ["Yes","No","Maybe","Ask later","Definitely","Doubtful"];
            return reply(`🎱 ${answers[Math.floor(Math.random() * answers.length)]}`);
        }
        case "fact": {
            try {
                const r = await axios.get("https://uselessfacts.jsph.pl/random.json?language=en", { timeout: 10000 });
                return reply(`💡 ${r.data.text}`);
            } catch { return reply("Could not fetch."); }
        }
        case "meme": {
            try {
                const r = await axios.get("https://meme-api.com/gimme", { timeout: 10000, headers: { "User-Agent": "Mozilla/5.0" } });
                return sock.sendMessage(jid, { image: { url: r.data.url }, caption: r.data.title }, { quoted: msg });
            } catch { return reply("No meme."); }
        }
        case "quote": {
            try {
                const r = await axios.get("https://api.quotable.io/random", { timeout: 10000 });
                return reply(`💬 "${r.data.content}" — ${r.data.author}`);
            } catch {
                try {
                    const z = await axios.get("https://zenquotes.io/api/random", { timeout: 10000 });
                    return reply(`💬 "${z.data[0].q}" — ${z.data[0].a}`);
                } catch { return reply("No quote."); }
            }
        }
        case "joke": {
            try {
                const r = await axios.get("https://v2.jokeapi.dev/joke/Any?type=single", { timeout: 10000 });
                return reply(`😂 ${r.data.joke}`);
            } catch { return reply("No joke."); }
        }
        case "hack": {
            const target = mentionedJid ? cleanNumber(mentionedJid) : senderClean;
            reply(`👨‍💻 Hacking ${target}...`);
            setTimeout(() => reply(`[${target}] Facebook password: *******`).catch(() => {}), 2000);
            setTimeout(() => reply(`[${target}] Instagram DMs downloading...`).catch(() => {}), 4000);
            setTimeout(() => reply("✅ Hack complete. Just kidding 😂").catch(() => {}), 6000);
            return;
        }
        case "tictactoe": {
            if (!isGroup) return reply("Group only.");
            if (tictactoeGames[jid]) return reply("A game is already running.");
            tictactoeGames[jid] = { board: ["1","2","3","4","5","6","7","8","9"], players: { X: senderClean, O: null }, turn: "X", startedAt: Date.now() };
            return reply(`🎮 Tic-Tac-Toe started!\nPlayer X: ${senderClean}\nJoin with .jointtt`);
        }
        case "jointtt": {
            if (!isGroup) return reply("Group only.");
            const g = tictactoeGames[jid];
            if (!g) return reply("No game. Use .tictactoe");
            if (g.players.X === senderClean) return reply("You're already X. Wait for another player.");
            if (g.players.O) return reply("Two players already.");
            g.players.O = senderClean;
            return reply(`Player O joined!\nBoard:\n${formatBoard(g.board)}`);
        }
        case "move": {
            if (!isGroup) return reply("Group only.");
            const g = tictactoeGames[jid];
            if (!g) return reply("No game. Use .tictactoe");
            if (g.players[g.turn] !== senderClean) return reply("Not your turn.");
            const pos = parseInt(text) - 1;
            if (isNaN(pos) || pos < 0 || pos > 8 || ["X","O"].includes(g.board[pos])) return reply("Invalid move.");
            g.board[pos] = g.turn;
            const combos = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
            let winner = null;
            for (const [a,b,c] of combos) if (g.board[a] === g.turn && g.board[b] === g.turn && g.board[c] === g.turn) winner = g.turn;
            if (winner) { delete tictactoeGames[jid]; return reply(`${winner} wins! 🎉`); }
            if (g.board.every((c) => ["X","O"].includes(c))) { delete tictactoeGames[jid]; return reply("Draw!"); }
            g.turn = g.turn === "X" ? "O" : "X";
            return reply(`Board:\n${formatBoard(g.board)}\n${g.turn}'s turn.`);
        }
        case "trivia": {
            if (!isGroup) return reply("Group only.");
            if (triviaSessions[jid]) return reply("Trivia already running.");
            try {
                const r = await axios.get("https://opentdb.com/api.php?amount=1", { timeout: 10000 });
                const q = r.data.results?.[0];
                if (!q) return reply("Could not fetch trivia.");
                const decode = (s) => String(s || "").replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
                const question = decode(q.question);
                const correct = decode(q.correct_answer);
                const all = [...q.incorrect_answers.map(decode), correct].sort(() => Math.random() - 0.5);
                triviaSessions[jid] = {
                    question, correctAnswer: correct,
                    timer: setTimeout(() => { reply(`⏰ Time up! Answer: ${correct}`).catch(() => {}); delete triviaSessions[jid]; }, 30000),
                };
                return reply(`🤔 Trivia (30s): ${question}\nOptions: ${all.join(", ")}`);
            } catch { return reply("Could not fetch trivia."); }
        }
        case "answer": {
            if (!isGroup) return reply("Group only.");
            const s = triviaSessions[jid];
            if (!s) return reply("No trivia running.");
            if (text.toLowerCase().trim() === s.correctAnswer.toLowerCase()) {
                clearTimeout(s.timer);
                delete triviaSessions[jid];
                return reply(`✅ Correct, ${senderClean}!`);
            }
            return reply("❌ Wrong.");
        }
        case "react": {
            if (!quotedMessage) return reply("Reply to a message to react.");
            try {
                await sock.sendMessage(jid, { react: { text: text || "❤️", key: { remoteJid: jid, fromMe: isQuotedFromMe(sock, contextInfo), id: contextInfo.stanzaId, participant: contextInfo.participant } } });
            } catch { return reply("Reaction failed."); }
            return;
        }
        case "coinflip":
        case "coin":
            return reply(`Coin: ${Math.random() > 0.5 ? "Heads" : "Tails"}`);
        case "number":
            return reply(`Your number: ${Math.floor(Math.random() * 100) + 1}`);
        case "color": {
            const colors = ["#FF0000","#00FF00","#0000FF","#FFFF00","#FF00FF","#00FFFF","#FFA500","#800080"];
            const names = ["Red","Green","Blue","Yellow","Magenta","Cyan","Orange","Purple"];
            const i = Math.floor(Math.random() * colors.length);
            return reply(`Your color: ${names[i]}\nHex: ${colors[i]}`);
        }
        case "wouldyourather":
        case "wyr": {
            const list = [
                "Fly 3ft off ground | Teleport only to places you've been",
                "Always speak your mind | Never speak again",
                "Live in treehouse | Live underwater",
                "Unlimited pizza | Unlimited sushi",
                "Talk to animals | Speak all human languages",
                "Be invisible | Read minds",
                "Rewind button | Pause button",
            ];
            const [a, b] = list[Math.floor(Math.random() * list.length)].split(" | ");
            return reply(`Would You Rather\nA) ${a}\nB) ${b}`);
        }
        case "neverhaveiever":
        case "nhi": {
            const list = [
                "Never have I ever pretended to be on a call to avoid someone.",
                "Never have I ever stalked an ex on social media.",
                "Never have I ever Googled my own name.",
                "Never have I ever fallen asleep in a meeting.",
                "Never have I ever eaten food off the floor.",
            ];
            return reply(`Never Have I Ever\n${list[Math.floor(Math.random() * list.length)]}`);
        }
        case "deepfry":
            return reply("Deepfried!\nSaturation: OVER 9000\nPixels: 4\n(Text only — needs actual image processing.)");
        case "jail": {
            const t = mentionedJid ? `@${cleanNumber(mentionedJid)}` : (text || senderClean);
            const crimes = ["Hacking the mainframe","Being too cool","Excessive rizz","Tax evasion (cool)","Memes without permit"];
            return reply(`JAIL SENTENCE\nPrisoner: ${t}\nCrime: ${crimes[Math.floor(Math.random() * crimes.length)]}\nSentence: ${Math.floor(Math.random() * 50) + 1} years`);
        }
        case "wanted": {
            const t = mentionedJid ? `@${cleanNumber(mentionedJid)}` : (text || senderClean);
            const rewards = ["$10,000,000","$50,000,000","1,000 BTC","Infinity Memes"];
            return reply(`WANTED\nName: ${t}\nReward: ${rewards[Math.floor(Math.random() * rewards.length)]}\nStatus: Armed & Dangerous`);
        }
        case "triggered":
            return reply(`TRIGGERED\n${text || senderClean} has been triggered!\n\nCALM DOWN`);
        case "blur": {
            const t = mentionedJid ? `@${cleanNumber(mentionedJid)}` : (text || "Something");
            return reply(`CENSORED\nContent: ${t}\nBlur level: MAXIMUM`);
        }
        case "slap": {
            const t = mentionedJid ? `@${cleanNumber(mentionedJid)}` : (text || "someone");
            return reply(`${senderClean} slapped ${t}!`);
        }
        case "hug": {
            const t = mentionedJid ? `@${cleanNumber(mentionedJid)}` : (text || "everyone");
            return reply(`${senderClean} hugged ${t}!`);
        }
        case "ship": {
            const parts = text.split(/[+&,]/).map((s) => s.trim()).filter(Boolean);
            if (parts.length < 2) return reply("Usage: .ship name1 + name2");
            const [p1, p2] = parts;
            const pct = Math.floor(Math.random() * 101);
            const name = p1.slice(0, 3) + p2.slice(-3);
            let emoji = "BROKEN";
            if (pct > 80) emoji = "FIRE"; else if (pct > 50) emoji = "LOVE"; else if (pct > 30) emoji = "OK";
            return reply(`Ship: ${p1} x ${p2}\nName: ${name}\n${pct}% ${emoji}`);
        }
        case "roast": {
            const t = text || senderClean;
            const list = [`${t} is like a software update - unnecessary.`, `${t} is why shampoo has instructions.`, `${t} brings nothing to the table.`, `If ${t} was a spice, they'd be flour.`];
            return reply(list[Math.floor(Math.random() * list.length)]);
        }
        case "insult": {
            const t = text || senderClean;
            const list = [`${t} has the energy of a Windows 95 loading screen.`, `${t} is proof evolution can go in reverse.`, `If brains were dynamite, ${t} wouldn't blow their nose.`, `${t} is a limited edition... of one.`, `${t} is the human equivalent of a 404 error.`];
            return reply(list[Math.floor(Math.random() * list.length)]);
        }
        case "compliment": {
            const t = text || senderClean;
            const list = [`${t} is more reliable than WiFi in a library.`, `${t} must be a triangle because they're acute.`, `${t} has perfect chaos-to-calm ratio.`, `If ${t} were a language, they'd be Python: elegant.`, `${t} is 10/10 no notes.`];
            return reply(list[Math.floor(Math.random() * list.length)]);
        }
        case "skull":
            return reply(`     ██████████\n    ██        ██\n   ███  ▀  ▀  ███\n   ██    ‿    ██\n   ██   ═══   ██\n    ██  ▄▄▄  ██\n     ████████\n   ██████████████`);
        case "glitch": {
            const chars = ["░","▒","▓","█","▄","▀","■","▪","▫","▬"];
            const input = Array.from(text || senderClean);
            return reply(input.map((c) => Math.random() > 0.5 ? chars[Math.floor(Math.random() * chars.length)] : c).join(""));
        }
        case "simulate": {
            const t = text || "User";
            const list = [`[SYSTEM] ${t} logged. FBI notified.`, `DANGER: ${t} detected. Self-destruct in 5... 4... 3...`, `${t} - IP added to global blacklist.`, `WARNING: ${t} compromised by Anonymous.`, `${t}'s webcam activated. Smile!`, `Satellite ${t} locked. Coordinates sent.`, `All passwords for ${t} changed to: *********`, `NSA backdoor established on ${t}.`];
            return reply(list[Math.floor(Math.random() * list.length)]);
        }
        case "ip": {
            const fake = `${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}`;
            const locs = ["Moscow, Russia","Pyongyang, NK","Tehran, Iran","Beijing, China","Lagos, Nigeria","Bogota, Colombia"];
            const isps = ["Anonymous Proxy","Tor Exit Node","DarkWeb ISP","Russian State Telecom"];
            return reply(`IP Lookup: ${text || senderClean}\nIP: ${fake}\nLocation: ${locs[Math.floor(Math.random() * locs.length)]}\nISP: ${isps[Math.floor(Math.random() * isps.length)]}\nStatus: EXPOSED`);
        }
        case "virus": {
            const viruses = ["WannaCry v3.0","Petya.Eternal","AgentTesla Pro","Pegasus Lite","BlackLotus Bootkit","XWorm RAT"];
            const payloads = ["Credentials extracted","Crypto wallets drained","Webcam uploaded","Keylogger installed"];
            return reply(`VIRUS DETECTED\nName: ${viruses[Math.floor(Math.random() * viruses.length)]}\nTarget: ${text || "Your device"}\nPayload: ${payloads[Math.floor(Math.random() * payloads.length)]}\n\nJust kidding. This is a WhatsApp bot.`);
        }
        case "creds": {
            const t = text || senderClean;
            const list = [`Email: ${t}@proton.me / Pass: P@ssw0rd!${Math.floor(Math.random() * 9999)}`, `Token: eyJ${Math.random().toString(36).slice(2, 20)}...`, `Card: **** **** **** ${Math.floor(Math.random() * 9000) + 1000} CVV: ${Math.floor(Math.random() * 900) + 100}`];
            return reply(`LEAKED CREDENTIALS\n${list[Math.floor(Math.random() * list.length)]}`);
        }
        case "ascii": {
            const arts = {
                skull: `  .-""-.\n /      \\\n|        |\n|,  .-.  |\n| )(___(  |\n|        |\n \\      /\n  '-..-'`,
                sword: `   /\n  /▌\n / ▌\n/  ▌\n   ▌\n   ▌\n  ═╪═\n  / \\`,
                dragon: `      __====-_  _-====___\n  _--^^^#####//      \\\\#####^^^--_`,
                heart: `   **     **\n  ****   ****\n ***********\n  *********\n   *******\n    *****\n     ***\n      *`,
                cat: `  /\\_/\\\n ( o.o )\n  > ^ <`,
            };
            return reply(arts[(text || "skull").toLowerCase()] || arts.skull);
        }

        // ═══ ADMIN GROUP COMMANDS ═══
        case "bot": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            const action = text.toLowerCase().trim();
            if (!groupSettings[jid]) groupSettings[jid] = {};
            if (action === "off") { groupSettings[jid].disabled = true; waInstance.saveGroupSettings(); return reply("🤖 Bot disabled in this group."); }
            if (action === "on") { groupSettings[jid].disabled = false; waInstance.saveGroupSettings(); return reply("🤖 Bot enabled."); }
            return reply("Usage: .bot on/off");
        }
        case "clear": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            const keys = waInstance.botMessageKeys[jid] || [];
            let n = 0;
            for (const k of keys) { try { await sock.sendMessage(jid, { delete: k }); n++; } catch {} }
            waInstance.botMessageKeys[jid] = [];
            return reply(`🧹 Cleared ${n} bot messages.`);
        }
        case "antilink": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!botIsAdmin) return reply("Bot needs to be admin first.");
            if (!groupSettings[jid]) groupSettings[jid] = {};
            const action = text.toLowerCase().trim();
            if (action === "on") { groupSettings[jid].antilink = true; waInstance.saveGroupSettings(); return reply("🔗 Antilink ON (blocks WhatsApp invite links)."); }
            if (action === "off") { groupSettings[jid].antilink = false; waInstance.saveGroupSettings(); return reply("🔗 Antilink OFF."); }
            return reply("Usage: .antilink on/off");
        }
        case "antibully": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!groupSettings[jid]) groupSettings[jid] = {};
            const gs = groupSettings[jid];
            const parts = text.trim().split(/\s+/);
            const sub = (parts[0] || "").toLowerCase();
            const rest = text.replace(/^\S+\s*/, "").trim();
            if (sub === "on") { gs.antibully = true; waInstance.saveGroupSettings(); return reply("🛡️ Antibully ON."); }
            if (sub === "off") { gs.antibully = false; waInstance.saveGroupSettings(); return reply("🛡️ Antibully OFF."); }
            if (sub === "status") {
                return reply(`🛡️ *Antibully Status*\n• Enabled: ${gs.antibully ? "ON" : "OFF"}\n• Built-in: ${ANTIBULLY_DEFAULT_TERMS.length} terms\n• Custom: ${(gs.antibullyWords || []).length}\n• Ignored: ${(gs.antibullyIgnored || []).length}\n• Warned: ${Object.keys(gs.antibullyWarns || {}).length}`);
            }
            if (sub === "addword") {
                if (!rest) return reply("Usage: .antibully addword <word1, word2>");
                if (!gs.antibullyWords) gs.antibullyWords = [];
                if (!gs.antibullyIgnored) gs.antibullyIgnored = [];
                const inputs = rest.split(",").map(normalizeForWordList).filter(Boolean);
                const added = [];
                for (const w of inputs) {
                    gs.antibullyIgnored = gs.antibullyIgnored.filter((x) => x !== w);
                    if (!gs.antibullyWords.includes(w)) { gs.antibullyWords.push(w); added.push(w); }
                }
                waInstance.saveGroupSettings();
                return reply(added.length ? `✅ Added: ${added.join(", ")}` : "ℹ️ Already present.");
            }
            if (sub === "delword") {
                if (!rest) return reply("Usage: .antibully delword <word>");
                if (!gs.antibullyWords) gs.antibullyWords = [];
                if (!gs.antibullyIgnored) gs.antibullyIgnored = [];
                const inputs = rest.split(",").map(normalizeForWordList).filter(Boolean);
                const removed = [];
                for (const w of inputs) {
                    const wasCustom = gs.antibullyWords.includes(w);
                    gs.antibullyWords = gs.antibullyWords.filter((x) => x !== w);
                    if (ANTIBULLY_DEFAULT_TERMS.includes(w) && !gs.antibullyIgnored.includes(w)) { gs.antibullyIgnored.push(w); removed.push(w); }
                    else if (wasCustom) removed.push(w);
                }
                waInstance.saveGroupSettings();
                return reply(removed.length ? `🗑 Removed: ${removed.join(", ")}` : "ℹ️ Not found.");
            }
            if (sub === "listwords") {
                const custom = gs.antibullyWords || [];
                const ignored = gs.antibullyIgnored || [];
                return reply(`📚 *Antibully Words*\n• Built-in: ${ANTIBULLY_DEFAULT_TERMS.length}\n• Custom (${custom.length}): ${custom.length ? custom.join(", ") : "none"}\n• Ignored (${ignored.length}): ${ignored.length ? ignored.join(", ") : "none"}`);
            }
            if (sub === "reset") {
                if (!mentionedJid) return reply("Tag a member: .antibully reset @user");
                const t = cleanNumber(mentionedJid);
                if (gs.antibullyWarns?.[t]) { delete gs.antibullyWarns[t]; waInstance.saveGroupSettings(); }
                return sock.sendMessage(jid, { text: `✅ Warnings reset for @${t}.`, mentions: [mentionedJid] }, { quoted: msg });
            }
            if (sub === "warns") {
                const w = gs.antibullyWarns || {};
                if (mentionedJid) {
                    const t = cleanNumber(mentionedJid);
                    return sock.sendMessage(jid, { text: `⚠️ @${t} has ${w[t] || 0}/3 warning(s).`, mentions: [mentionedJid] }, { quoted: msg });
                }
                const entries = Object.entries(w);
                if (!entries.length) return reply("✅ No active warnings.");
                return reply(`⚠️ *Warnings*\n${entries.map(([n, c]) => `• ${n}: ${c}/3`).join("\n")}`);
            }
            return reply("Usage: .antibully on/off|status|addword|delword|listwords|warns|reset");
        }
        case "welcome": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!groupSettings[jid]) groupSettings[jid] = {};
            const action = text.toLowerCase().trim();
            if (action === "on") { groupSettings[jid].welcome = true; waInstance.saveGroupSettings(); return reply("👋 Welcome ON."); }
            if (action === "off") { groupSettings[jid].welcome = false; waInstance.saveGroupSettings(); return reply("👋 Welcome OFF."); }
            return reply("Usage: .welcome on/off");
        }
        case "goodbye": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!groupSettings[jid]) groupSettings[jid] = {};
            const action = text.toLowerCase().trim();
            if (action === "on") { groupSettings[jid].goodbye = true; waInstance.saveGroupSettings(); return reply("🚪 Goodbye ON."); }
            if (action === "off") { groupSettings[jid].goodbye = false; waInstance.saveGroupSettings(); return reply("🚪 Goodbye OFF."); }
            return reply("Usage: .goodbye on/off");
        }
        case "setwelcome": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!text) return reply("Provide a message.");
            if (!groupSettings[jid]) groupSettings[jid] = {};
            groupSettings[jid].welcomeText = text;
            waInstance.saveGroupSettings();
            return reply("✅ Welcome message set.");
        }
        case "setgoodbye": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!text) return reply("Provide a message.");
            if (!groupSettings[jid]) groupSettings[jid] = {};
            groupSettings[jid].goodbyeText = text;
            waInstance.saveGroupSettings();
            return reply("✅ Goodbye message set.");
        }
        case "tagall": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            const members = (groupMeta?.participants || []).map((p) => p.id).filter(Boolean);
            for (let i = 0; i < members.length; i += 200) {
                try { await sock.sendMessage(jid, { text: text || "📢 Everyone!", mentions: members.slice(i, i + 200) }); } catch {}
            }
            return;
        }
        case "hidetag": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            const members = (groupMeta?.participants || []).map((p) => p.id).filter(Boolean);
            for (let i = 0; i < members.length; i += 200) {
                try { await sock.sendMessage(jid, { text: "\u200e", mentions: members.slice(i, i + 200) }); } catch {}
            }
            return;
        }
        case "announce": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            const members = (groupMeta?.participants || []).map((p) => p.id).filter(Boolean);
            for (let i = 0; i < members.length; i += 200) {
                try { await sock.sendMessage(jid, { text: text || "📢 Attention!", mentions: members.slice(i, i + 200) }); } catch {}
            }
            return;
        }
        case "lock": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            try { await sock.groupSettingUpdate(jid, "announcement"); return reply("🔒 Group locked."); }
            catch { return reply("Failed."); }
        }
        case "unlock": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            try { await sock.groupSettingUpdate(jid, "not_announcement"); return reply("🔓 Group unlocked."); }
            catch { return reply("Failed."); }
        }
        case "del": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!contextInfo?.stanzaId) return reply("Reply to a message.");
            try {
                await sock.sendMessage(jid, { delete: { remoteJid: jid, fromMe: isQuotedFromMe(sock, contextInfo), id: contextInfo.stanzaId, participant: contextInfo.participant } });
                return reply("🗑 Deleted.");
            } catch { return reply("Failed."); }
        }

        // ═══ MODERATION ═══
        case "kick":
        case "promote":
        case "demote": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!botIsAdmin) return reply("Bot needs to be admin.");
            if (!mentionedJid) return reply("Mention someone.");
            const target = cleanNumber(mentionedJid);
            const err = await validateModerationTarget(target);
            if (err) return reply(err);
            const action = command === "kick" ? "remove" : command;
            try {
                await sock.groupParticipantsUpdate(jid, [mentionedJid], action);
                return reply(`✅ ${command} successful.`);
            } catch (err2) { return reply(`Failed: ${err2.message || "unknown"}`); }
        }
        case "add": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!botIsAdmin) return reply("Bot needs to be admin.");
            const num = text.replace(/[^0-9]/g, "");
            if (num.length < 7 || num.length > 15) return reply("Provide valid number.");
            try {
                await sock.groupParticipantsUpdate(jid, [num + "@s.whatsapp.net"], "add");
                return reply("✅ Added.");
            } catch { return reply("Failed to add."); }
        }
        case "ban": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!botIsAdmin) return reply("Bot needs to be admin.");
            if (!mentionedJid) return reply("Mention someone.");
            const target = cleanNumber(mentionedJid);
            const err = await validateModerationTarget(target);
            if (err) return reply(err);
            try {
                await sock.groupParticipantsUpdate(jid, [mentionedJid], "remove");
                return reply(`Banned ${target}.`);
            } catch (e) { return reply(`Failed: ${e.message || "unknown"}`); }
        }
        case "mute": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!mentionedJid) return reply("Mention someone.");
            const target = cleanNumber(mentionedJid);
            const err = await validateModerationTarget(target);
            if (err) return reply(err);
            const mins = parseInt(text) || 10;
            const ms = Math.min(mins, 1440) * 60000;
            mutedUsers[`${jid}_${target}`] = Date.now() + ms;
            return reply(`🔇 Muted ${target} for ${Math.round(ms / 60000)} min.`);
        }
        case "unmute": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!mentionedJid) return reply("Mention someone.");
            delete mutedUsers[`${jid}_${cleanNumber(mentionedJid)}`];
            return reply("🔊 Unmuted.");
        }
        case "warn": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!mentionedJid) return reply("Mention someone.");
            const target = cleanNumber(mentionedJid);
            const key = `${jid}_${target}`;
            warns[key] = (warns[key] || 0) + 1;
            return reply(`⚠️ ${target} has ${warns[key]} warning(s).`);
        }
        case "shadowban": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!mentionedJid) return reply("Usage: .shadowban @user [mins]");
            const target = cleanNumber(mentionedJid);
            const err = await validateModerationTarget(target);
            if (err) return reply(err);
            const mins = Math.min(parseInt(text) || 60, 1440);
            waInstance.shadowbanned[target] = Date.now() + mins * 60000;
            return reply(`👻 ${target} shadowbanned ${mins} min.`);
        }
        case "freeze": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!mentionedJid) return reply("Usage: .freeze @user [mins]");
            const target = cleanNumber(mentionedJid);
            const err = await validateModerationTarget(target);
            if (err) return reply(err);
            const mins = Math.min(parseInt(text) || 10, 1440);
            const until = Date.now() + mins * 60000;
            mutedUsers[`${jid}_${target}`] = until;
            waInstance.frozenUsers[target] = { until, group: jid };
            return reply(`❄️ ${target} frozen ${mins} min (mute + auto-delete).`);
        }
        case "unfreeze": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!mentionedJid) return reply("Usage: .unfreeze @user");
            const target = cleanNumber(mentionedJid);
            delete waInstance.frozenUsers[target];
            delete mutedUsers[`${jid}_${target}`];
            if (groupSettings[jid]?.blacklist) {
                groupSettings[jid].blacklist = groupSettings[jid].blacklist.filter((x) => x !== target);
                waInstance.saveGroupSettings();
            }
            return reply(`✅ ${target} unfrozen.`);
        }
        case "restrict": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!mentionedJid) return reply("Usage: .restrict @user [mins]");
            const target = cleanNumber(mentionedJid);
            const err = await validateModerationTarget(target);
            if (err) return reply(err);
            const mins = Math.min(parseInt(text) || 60, 1440);
            if (!groupSettings[jid]) groupSettings[jid] = {};
            if (!groupSettings[jid].restricted) groupSettings[jid].restricted = {};
            groupSettings[jid].restricted[target] = { nolinks: true, nomedia: true, nostickers: true, expires: Date.now() + mins * 60000 };
            waInstance.saveGroupSettings();
            return reply(`🚫 ${target} restricted ${mins} min (no links/media/stickers).`);
        }
        case "ratelimit": {
            if (!isGroup) return reply("Group only.");
            if (!isAdmin) return reply("Admin only.");
            if (!mentionedJid) return reply("Usage: .ratelimit @user [mins]");
            const target = cleanNumber(mentionedJid);
            const err = await validateModerationTarget(target);
            if (err) return reply(err);
            const mins = Math.min(parseInt(text) || 30, 1440);
            waInstance.ratelimitData[target] = { maxMessagesPerMinute: 1, maxMediaPerHour: 0, enabled: true, expiresAt: Date.now() + mins * 60000 };
            return reply(`⏳ ${target} rate-limited ${mins} min (1 msg/min, no media).`);
        }
        case "wipe": {
            if (!isSupremeOwner) return reply("❌ Supreme owner only.");
            if (!text) return reply("Usage: .wipe 234XXXXXXXXXX");
            const targetNum = text.replace(/[^0-9]/g, "");
            if (targetNum.length < 7) return reply("Invalid number.");
            const targetJid = targetNum + "@s.whatsapp.net";
            let wiped = 0;
            try {
                const all = await sock.groupFetchAllParticipating();
                for (const [gid] of Object.entries(all)) {
                    try { await sock.groupParticipantsUpdate(gid, [targetJid], "remove"); wiped++; } catch {}
                }
            } catch {}
            try { await sock.updateBlockStatus(targetJid, "block"); } catch {}
            const gblPath = path.join(SESSION_DIR, "global_blacklist.json");
            let gbl = readJsonSafe(gblPath, []);
            if (!Array.isArray(gbl)) gbl = [];
            if (!gbl.includes(targetNum)) gbl.push(targetNum);
            writeJsonAtomic(gblPath, gbl);
            return reply(`Wiped ${targetNum} from ${wiped} group(s). Globally blacklisted.`);
        }
        case "unwipe": {
            if (!isSupremeOwner) return reply("❌ Supreme owner only.");
            if (!text) return reply("Usage: .unwipe 234XXXXXXXXXX");
            const targetNum = text.replace(/[^0-9]/g, "");
            if (targetNum.length < 7) return reply("Invalid number.");
            const gblPath = path.join(SESSION_DIR, "global_blacklist.json");
            let gbl = readJsonSafe(gblPath, []);
            if (!Array.isArray(gbl)) gbl = [];
            gbl = gbl.filter((n) => n !== targetNum);
            writeJsonAtomic(gblPath, gbl);
            try { await sock.updateBlockStatus(targetNum + "@s.whatsapp.net", "unblock"); } catch {}
            return reply(`✅ ${targetNum} removed from global blacklist and unblocked.`);
        }
        case "restore":
        case "antidelete":
        case "undlt": {
            if (!isSupremeOwner && !isBotOwner && !(isGroup && isAdmin)) return reply("❌ Admin/owner only.");
            const logs = waInstance.messageLog[jid] || [];
            if (text) {
                const num = text.replace(/[^0-9]/g, "");
                const userLogs = logs.filter((m) => m.sender === num).slice(-10).reverse();
                if (!userLogs.length) return reply(`❌ No logged messages for ${num}.`);
                let report = `📋 *Last ${userLogs.length} from ${num}:*\n\n`;
                userLogs.forEach((m, i) => {
                    const time = new Date(m.timestamp).toLocaleTimeString();
                    const tag = m.type !== "text" ? ` [${m.type}]` : "";
                    report += `${i + 1}. [${time}]${tag} ${m.text || `(${m.type})`}\n`;
                });
                return reply(report);
            }
            if (!logs.length) return reply("❌ No messages logged yet.");
            const recent = logs.slice(-30).reverse();
            let result = `📋 *Last ${recent.length} messages:*\n\n`;
            recent.forEach((m, i) => {
                const time = new Date(m.timestamp).toLocaleTimeString();
                let prefix = "💬";
                if (m.type === "image") prefix = "📸";
                else if (m.type === "video") prefix = "🎥";
                else if (m.type === "audio") prefix = "🎵";
                else if (m.type === "sticker") prefix = "🎨";
                else if (m.type === "document") prefix = "📎";
                else if (m.type === "contact") prefix = "👤";
                else if (m.type === "location") prefix = "📍";
                result += `${prefix} [${time}] ${m.sender}: ${m.text || `(${m.type})`}\n`;
            });
            return reply(result + "\n_To see a specific user: .restore 234XXXXXXXXXX_");
        }
        case "clearlog": {
            if (!isSupremeOwner && !isBotOwner && !(isGroup && isAdmin)) return reply("❌ Admin/owner only.");
            waInstance.messageLog[jid] = [];
            waInstance.saveMessageLog();
            return reply("🗑 Log cleared.");
        }

        // ═══ BROADCAST ═══
        case "addtargets": {
            if (!isSupremeOwner && !isBotOwner) return reply("❌ Bot owner only.");
            if (!text) return reply("Usage: .addtargets 2348012340001,2348012340002");
            const targetFile = path.join(SESSION_DIR, waInstance.sessionId, "broadcast_targets.txt");
            fs.mkdirSync(path.dirname(targetFile), { recursive: true });
            const newNums = text.split(/[,;\n\s]+/).map((n) => n.replace(/[^0-9]/g, "")).filter((n) => /^\d{7,15}$/.test(n));
            if (!newNums.length) return reply("❌ No valid numbers.");
            let existing = [];
            if (fs.existsSync(targetFile)) {
                existing = fs.readFileSync(targetFile, "utf8").split(/[\r\n]+/).map((n) => n.replace(/[^0-9]/g, "")).filter((n) => /^\d{7,15}$/.test(n));
            }
            const all = [...new Set([...existing, ...newNums])];
            if (all.length > 3000) return reply(`❌ Max 3000 targets. Have ${existing.length}, adding ${newNums.length}.`);
            fs.writeFileSync(targetFile, all.join("\n"));
            return reply(`✅ Added ${newNums.length} targets. Total: ${all.length}/3000.`);
        }
        case "listtargets": {
            if (!isSupremeOwner && !isBotOwner) return reply("❌ Bot owner only.");
            const f = path.join(SESSION_DIR, waInstance.sessionId, "broadcast_targets.txt");
            if (!fs.existsSync(f)) return reply("📋 Target list empty.");
            const nums = fs.readFileSync(f, "utf8").split(/[\r\n]+/).filter((n) => n.length >= 7);
            if (!nums.length) return reply("📋 Target list empty.");
            const preview = nums.slice(0, 20).join("\n");
            const more = nums.length > 20 ? `\n... and ${nums.length - 20} more` : "";
            return reply(`📋 *Targets*\nTotal: ${nums.length}/3000\n\n${preview}${more}`);
        }
        case "cleartargets": {
            if (!isSupremeOwner && !isBotOwner) return reply("❌ Bot owner only.");
            const f = path.join(SESSION_DIR, waInstance.sessionId, "broadcast_targets.txt");
            if (fs.existsSync(f)) fs.writeFileSync(f, "");
            if (waInstance._broadcastState) waInstance._broadcastState.active = false;
            waInstance._broadcastState = null;
            return reply("🗑 Targets and broadcast state cleared.");
        }
        case "broadcastpm": {
            if (!isSupremeOwner && !isBotOwner) return reply("❌ Bot owner only.");
            if (!text) return reply("Usage: .broadcastpm Your message");
            const f = path.join(SESSION_DIR, waInstance.sessionId, "broadcast_targets.txt");
            if (!fs.existsSync(f)) return reply("❌ No targets. Use .addtargets first.");
            const nums = fs.readFileSync(f, "utf8").split(/[\r\n]+/).filter((n) => n.length >= 7);
            if (!nums.length) return reply("❌ Target list empty.");
            if (waInstance._broadcastState?.active) {
                const s = waInstance._broadcastState;
                return reply(`⏳ Broadcast already running: ${s.sent + s.failed}/${s.total}`);
            }
            const BATCH = 50;
            const WAIT = 5 * 60 * 1000;
            waInstance._broadcastState = {
                active: true, numbers: nums, total: nums.length, sent: 0, failed: 0, notOnWA: 0,
                currentIndex: 0, startedAt: Date.now(), waiting: false, nextBatchAt: 0,
                message: text, failureDetails: {},
            };
            await reply(`📤 Broadcast started\nTotal: ${nums.length}\nBatch: ${BATCH}, wait: 5min\nEst: ~${Math.ceil(nums.length / BATCH) * 5}min`);
            processNextBatch(waInstance, sock, jid, BATCH, WAIT, config);
            return;
        }
        case "cancelbroadcast": {
            if (!isSupremeOwner && !isBotOwner) return reply("❌ Bot owner only.");
            if (!waInstance._broadcastState?.active) return reply("❌ No active broadcast.");
            waInstance._broadcastState.active = false;
            waInstance._broadcastState = null;
            return reply("🛑 Broadcast cancelled.");
        }
        case "failed": {
            if (!isSupremeOwner && !isBotOwner) return reply("❌ Bot owner only.");
            const f = path.join(SESSION_DIR, waInstance.sessionId, "broadcast_failures.json");
            const s = waInstance._broadcastState;
            if (s?.failureDetails && Object.keys(s.failureDetails).length > 0) {
                return await showFailedReport(sock, jid, s.failureDetails, s, "active");
            }
            if (fs.existsSync(f)) {
                try {
                    const report = JSON.parse(fs.readFileSync(f, "utf8"));
                    if (report.failures && Object.keys(report.failures).length > 0) {
                        return await showFailedReport(sock, jid, report.failures, report, "saved");
                    }
                } catch {}
            }
            return reply("✅ No failed deliveries.");
        }
        case "resendfailed": {
            if (!isSupremeOwner && !isBotOwner) return reply("❌ Bot owner only.");
            const f = path.join(SESSION_DIR, waInstance.sessionId, "broadcast_failures.json");
            const s = waInstance._broadcastState;
            let failedNums = [];
            let message = "";
            if (s?.failureDetails && Object.keys(s.failureDetails).length > 0) {
                failedNums = Object.keys(s.failureDetails);
                message = s.message;
            } else if (fs.existsSync(f)) {
                try {
                    const r = JSON.parse(fs.readFileSync(f, "utf8"));
                    if (r.failures && Object.keys(r.failures).length > 0) {
                        failedNums = Object.keys(r.failures);
                        message = r.message || "";
                    }
                } catch {}
            }
            if (!failedNums.length) return reply("✅ No failed numbers to resend.");
            if (!message && !text) return reply("❌ No saved message. Provide: .resendfailed Your message");
            const finalMsg = message || text;
            await reply(`🔄 Resending to ${failedNums.length} numbers in background...`);
            resendFailedBackground(waInstance, sock, jid, failedNums, finalMsg, config);
            return;
        }

        // ═══ LECTURE TIMETABLE ═══
        case "timetable": {
            const list = await syncTimetableFromMongo();
            if (!list.length) return reply("📅 No lectures. Use .addclass Day | HH:MM | Course | Title | Venue");
            const lines = list.map((l, i) => `${i + 1}. [${DAY_NAMES[l.dayOfWeek] ?? l.dayOfWeek} ${l.startTime}] *${l.course}*${l.title ? ` - ${l.title}` : ""}${l.venue ? ` @ ${l.venue}` : ""}`);
            return reply(`📅 *Lecture Timetable (WAT)*\n\n${lines.join("\n")}`);
        }
        case "addclass": {
            if (!isSupremeOwner && !isBotOwner) return reply("❌ Bot owner only.");
            if (!text.includes("|")) return reply("Usage: .addclass Tue | 17:00 | MTH 161 | Statistics | Eng Hall");
            const [dayRaw, timeRaw, courseRaw, titleRaw, venueRaw] = text.split("|").map((s) => s.trim());
            const dow = parseDayOfWeek(dayRaw);
            if (dow === null) return reply("❌ Invalid day. Use Mon–Sun or 0–6.");
            if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(timeRaw || "")) return reply("❌ Invalid time. Use HH:MM (24h).");
            if (!courseRaw) return reply("❌ Course required.");
            const list = await syncTimetableFromMongo();
            list.push({ dayOfWeek: dow, startTime: timeRaw, course: courseRaw, title: titleRaw || "", venue: venueRaw || "" });
            await saveLectureTimetable(list);
            return reply(`✅ Added *${courseRaw}* on ${DAY_NAMES[dow]} at ${timeRaw}.`);
        }
        case "delclass": {
            if (!isSupremeOwner && !isBotOwner) return reply("❌ Bot owner only.");
            const idx = parseInt(text, 10) - 1;
            const list = await syncTimetableFromMongo();
            if (Number.isNaN(idx) || idx < 0 || idx >= list.length) return reply("Usage: .delclass <number>");
            const [removed] = list.splice(idx, 1);
            await saveLectureTimetable(list);
            return reply(`🗑 Removed *${removed.course}* (${DAY_NAMES[removed.dayOfWeek] ?? removed.dayOfWeek} ${removed.startTime}).`);
        }
        case "remindnow": {
            if (!isSupremeOwner && !isBotOwner) return reply("❌ Bot owner only.");
            if (!LECTURE_GROUP_JID) return reply("❌ LECTURE_GROUP_JID not set.");
            const target = getLectureSenderSession();
            if (!target) return reply("❌ No connected session.");
            const list = await syncTimetableFromMongo();
            const nextUp = getNextUpcomingLecture(list, Date.now());
            const sample = nextUp?.lecture || list[0];
            if (!sample) return reply("❌ No lectures in timetable.");
            await sendGroupLectureReminder(target, LECTURE_GROUP_JID, sample, nextUp?.minsUntilStart ?? 30, nextUp);
            return reply("✅ Sent reminder to group.");
        }
        case "testremind": {
            if (!isSupremeOwner && !isBotOwner) return reply("❌ Bot owner only.");
            const list = await syncTimetableFromMongo();
            const nextUp = getNextUpcomingLecture(list, Date.now());
            const sample = nextUp?.lecture || list[0] || { dayOfWeek: 3, startTime: "08:00", course: "GNS 101", title: "", venue: "TBA" };
            const selfJid = decodeJidSafe(sock.user?.id) || sender;
            await sock.sendMessage(selfJid, { text: "[SELF TEST]\n\n" + formatLectureMessage(sample, nextUp?.minsUntilStart ?? 0, nextUp) });
            return reply("✅ Test sent to your own chat.");
        }

        default:
            return reply("❓ Unknown command. Use .menu");
        }
    } catch (err) {
        console.error("Command error:", err);
        try { await reply("❌ Error occurred"); } catch {}
    }
}

// ── Helpers used by switch ──
function menuText(config) {
    return `╭━━━【 ${config.botName} 】━━━╮
┃ 👑 Owner: ${config.ownerName}
┃ ⚡ Status: Active
┃ 🌐 Version: 2.5
╰━━━━━━━━━━━━━━━━━━━━╯

╭━━━〔 🛠 ADMIN 〕━━━╮
┃.kick @user
┃.promote @user
┃.demote @user
┃.add 234XXXXXXXXXX
┃.tagall [msg]
┃.hidetag
┃.announce [msg]
┃.lock / .unlock
┃.del (reply)
┃.mute @user [mins]
┃.unmute @user
┃.warn @user
┃.welcome on/off
┃.goodbye on/off
┃.setwelcome [text]
┃.setgoodbye [text]
┃.antilink on/off
┃.antibully on/off
┃.bot on/off
╰━━━━━━━━━━━━━━━━━━━━╯

╭━━━〔 🔨 ENFORCEMENT 〕━━━╮
┃.ban @user
┃.shadowban @user [mins]
┃.freeze @user [mins]
┃.unfreeze @user
┃.restrict @user [mins]
┃.ratelimit @user [mins]
╰━━━━━━━━━━━━━━━━━━━━╯

╭━━━〔 ⚙️ CORE 〕━━━╮
┃.ping
┃.runtime
┃.pair 234XXXXXXXXXX
┃.ai [question]
┃.ask [question]
┃.define [word]
┃.summarize
┃.calc [expression]
┃.translate [lang] [text]
┃.qr [text]
┃.url [link]
┃.poll Q|A|B|...
╰━━━━━━━━━━━━━━━━━━━━╯

╭━━━〔 📸 MEDIA 〕━━━╮
┃.play [song]
┃.ytmp3 [url]
┃.tiktok [url]
┃.sticker (reply)
┃.toimg (reply)
┃.viewonce (reply)
╰━━━━━━━━━━━━━━━━━━━━╯

╭━━━〔 👤 USER 〕━━━╮
┃.profile @user
┃.id
┃.me
┃.owner
┃.groups (owner)
┃.afk [msg]
┃.notes add|list|get|delete
┃.claim [code]
┃.generatecode (owner)
╰━━━━━━━━━━━━━━━━━━━━╯

╭━━━〔 🎮 FUN 〕━━━╮
┃.dice / .roll XdY
┃.rps rock|paper|scissors
┃.8ball [question]
┃.fact / .meme / .quote / .joke
┃.hack @user
┃.tictactoe / .jointtt / .move N
┃.trivia / .answer [text]
┃.react [emoji]
┃.coinflip / .number / .color
┃.wyr / .nhi
┃.slap / .hug / .ship / .roast
┃.skull / .glitch / .ascii
┃.simulate / .ip / .virus / .creds
┃.insult / .compliment / .deepfry
┃.jail / .wanted / .triggered / .blur
╰━━━━━━━━━━━━━━━━━━━━╯

╭━━━〔 📅 LECTURES 〕━━━╮
┃.timetable
┃.addclass Day | HH:MM | Course | Title | Venue
┃.delclass N
┃.remindnow (owner)
┃.testremind (owner)
╰━━━━━━━━━━━━━━━━━━━━╯

╭━━━〔 📤 BROADCAST (owner) 〕━━━╮
┃.addtargets 234...,234...
┃.listtargets
┃.cleartargets
┃.broadcastpm [msg]
┃.cancelbroadcast
┃.failed
┃.resendfailed [msg]
╰━━━━━━━━━━━━━━━━━━━━╯

╭━━━〔 👑 OWNER 〕━━━╮
┃.setowner [name]
┃.setbotname [name]
┃.setprefix [char]
┃.private / .public
┃.log
┃.clear
┃.block / .unblock
┃.report 234XX reason
┃.reset
┃.factoryreset (supreme)
╰━━━━━━━━━━━━━━━━━━━━╯

═══════════════════════════
🤖 BOT BY GODSTRIKE
═══════════════════════════`;
}

async function showFailedReport(sock, jid, failures, stats, source) {
    const nums = Object.keys(failures);
    if (!nums.length) return;
    const reasons = {};
    for (const [num, d] of Object.entries(failures)) {
        const r = d.reason || "unknown";
        if (!reasons[r]) reasons[r] = [];
        reasons[r].push(num);
    }
    const labels = {
        "not_on_whatsapp": "📵 Not on WhatsApp",
        "still_not_on_whatsapp": "📵 Still not on WhatsApp",
        "blocked_me": "🚫 Blocked",
        "rate_limited": "⏳ Rate limited",
        "timeout": "⏰ Timeout",
        "unknown_error": "❓ Unknown",
        "unknown": "❓ Unknown",
    };
    let report = `📋 *Failed Report*\nSource: ${source === "active" ? "Active" : "Saved"}\nTotal: ${nums.length}\n\n`;
    for (const [r, ns] of Object.entries(reasons)) {
        const label = labels[r] || `❓ ${r}`;
        report += `${label}: ${ns.length}\n${ns.slice(0, 10).join(", ")}${ns.length > 10 ? `\n... and ${ns.length - 10} more` : ""}\n\n`;
    }
    report += "Use .resendfailed to retry.";
    const parts = report.match(/[\s\S]{1,4000}/g) || [report];
    for (const p of parts) {
        try { await sock.sendMessage(jid, { text: p }); } catch {}
    }
}

async function processNextBatch(waInstance, sock, jid, batchSize, waitTime, config) {
    const state = waInstance._broadcastState;
    if (!state?.active) return;

    if (waInstance._broadcastState !== state) return; // cancelled externally

    const batch = state.numbers.slice(state.currentIndex, state.currentIndex + batchSize);
    if (!batch.length) {
        state.active = false;
        state.completedAt = Date.now();
        const failFile = path.join(SESSION_DIR, waInstance.sessionId, "broadcast_failures.json");
        try {
            fs.writeFileSync(failFile, JSON.stringify({
                broadcastStarted: new Date(state.startedAt).toLocaleString(),
                broadcastEnded: new Date().toLocaleString(),
                total: state.total, sent: state.sent, totalFailed: state.failed, notOnWA: state.notOnWA,
                message: state.message, failures: state.failureDetails || {},
            }, null, 2));
        } catch {}
        try { await sock.sendMessage(jid, { text: `✅ Broadcast complete\nTotal: ${state.total}\nSent: ${state.sent}\nFailed: ${state.failed}\nUse .failed to see failures.` }); } catch {}
        return;
    }

    let batchSent = 0, batchFailed = 0;
    try { await sock.sendMessage(jid, { text: `🔄 Batch ${Math.floor(state.currentIndex / batchSize) + 1}/${Math.ceil(state.total / batchSize)}\n${batch.length} messages...\nOverall: ${state.sent + state.failed}/${state.total}` }); } catch {}

    for (const num of batch) {
        if (waInstance._broadcastState?.active !== true) return; // cancelled mid-batch
        const targetJid = num + "@s.whatsapp.net";
        let reason = null;
        try {
            const exists = await checkNumberExists(sock, num);
            if (!exists) { state.notOnWA++; state.failed++; batchFailed++; reason = "not_on_whatsapp"; }
            else {
                await sock.sendMessage(targetJid, { text: `📢 *BROADCAST*\n\n${state.message}\n\n— ${config.botName}` });
                state.sent++; batchSent++;
            }
        } catch (err) {
            state.failed++; batchFailed++;
            reason = err.message?.includes("blocked") ? "blocked_me" : err.message?.includes("rate") ? "rate_limited" : "unknown_error";
        }
        if (reason) {
            if (!state.failureDetails) state.failureDetails = {};
            state.failureDetails[num] = { reason, timestamp: Date.now(), batch: Math.floor(state.currentIndex / batchSize) + 1 };
        }
        await wait(200);
    }
    state.currentIndex += batch.length;

    try { await sock.sendMessage(jid, { text: `✅ Batch complete\nSent: ${batchSent}, failed: ${batchFailed}\nOverall: ${state.sent}/${state.total}\n⏳ Waiting ${Math.round(waitTime / 60000)} min...` }); } catch {}

    if (waInstance._broadcastState?.active !== true) return;
    state.waiting = true;
    state.nextBatchAt = Date.now() + waitTime;
    setTimeout(() => { processNextBatch(waInstance, sock, jid, batchSize, waitTime, config).catch(console.error); }, waitTime);
}

async function resendFailedBackground(waInstance, sock, jid, failedNums, message, config) {
    let resent = 0, stillFailed = 0;
    const newFailures = {};
    for (const num of failedNums) {
        const targetJid = num + "@s.whatsapp.net";
        let reason = null;
        try {
            const exists = await checkNumberExists(sock, num);
            if (!exists) { stillFailed++; reason = "still_not_on_whatsapp"; }
            else {
                await sock.sendMessage(targetJid, { text: `📢 *BROADCAST (Resend)*\n\n${message}\n\n— ${config.botName}` });
                resent++;
                continue;
            }
        } catch (err) {
            stillFailed++;
            reason = err.message?.includes("blocked") ? "blocked_me" : err.message?.includes("rate") ? "rate_limited" : "unknown_error";
        }
        if (reason) newFailures[num] = { reason, timestamp: Date.now(), batch: 0, isResend: true };
        await wait(200);
    }
    try {
        const failFile = path.join(SESSION_DIR, waInstance.sessionId, "broadcast_failures.json");
        fs.writeFileSync(failFile, JSON.stringify({ total: failedNums.length, sent: resent, totalFailed: stillFailed, message, failures: newFailures }, null, 2));
    } catch {}
    try {
        await sock.sendMessage(jid, { text: `✅ Resend complete\nAttempted: ${failedNums.length}\nSent: ${resent}\nFailed: ${stillFailed}\nUse .failed to see remaining.` });
    } catch {}
}

// ── Boot ──
function restoreSessions() {
    if (!fs.existsSync(SESSION_DIR)) return;
    const dirs = fs.readdirSync(SESSION_DIR).filter((f) => {
        try { return fs.statSync(path.join(SESSION_DIR, f)).isDirectory(); } catch { return false; }
    });
    for (const number of dirs) {
        if (!/^\d{7,15}$/.test(number)) continue;
        if (sessions[number]) continue;
        const wa = new WA(number);
        sessions[number] = wa;
        setTimeout(() => wa.start().catch((err) => console.error(`Start ${number} failed:`, err.message)), 1000 + Math.random() * 1000);
    }
}

async function restoreSessionsFromMongo() {
    if (!process.env.MONGO_URI) {
        console.log("⚠️ MONGO_URI not set; skipping Mongo restore.");
        return;
    }
    try {
        const col = await getMongoAuthCollection();
        const docs = await col.find({ _id: /creds/i }).project({ _id: 1 }).toArray();
        const found = new Set();
        for (const doc of docs) {
            const m = String(doc._id || "").match(/(\d{10,15})/);
            if (m) found.add(m[1]);
        }
        console.log(`🔎 Mongo scan: ${found.size} sessions.`);
        for (const number of found) {
            if (sessions[number]) continue;
            const wa = new WA(number);
            sessions[number] = wa;
            setTimeout(() => wa.start().catch((err) => console.error(`Start ${number} failed:`, err.message)), 1000 + Math.random() * 1000);
        }
    } catch (err) { console.error("restoreSessionsFromMongo:", err.message || err); }
}

// ── Telegram ──
tgBot.command("pair", async (ctx) => {
    if (ctx.from.id !== SUPREME_TELEGRAM_ID) return ctx.reply("Unauthorized.");
    const num = ctx.message.text.split(" ")[1]?.replace(/[^0-9]/g, "");
    if (!num || num.length < 7) return ctx.reply("Usage: /pair 2348012345678");
    try {
        if (!sessions[num]) { sessions[num] = new WA(num); await sessions[num].start(); }
        const r = await sessions[num].pair();
        if (r.success) await ctx.reply(`PAIRING CODE:\n${r.code}\n\nWhatsApp → Settings → Linked Devices → Link with phone number`);
        else await ctx.reply(`ERROR: ${r.message}`);
    } catch (err) { await ctx.reply(`PAIR ERROR: ${err.message || err}`); }
});

tgBot.command("sessions", (ctx) => {
    if (ctx.from.id !== SUPREME_TELEGRAM_ID) return ctx.reply("Unauthorized.");
    const list = Object.entries(sessions).map(([n, w]) => `${n} - ${w.connected ? "✅" : "⭕"}`).join("\n") || "None";
    ctx.reply(`Active sessions:\n${list}`);
});

tgBot.command("unpair", async (ctx) => {
    if (ctx.from.id !== SUPREME_TELEGRAM_ID) return ctx.reply("Unauthorized.");
    const num = ctx.message.text.split(" ")[1]?.replace(/[^0-9]/g, "");
    if (!num) return ctx.reply("Usage: /unpair 2348012345678");
    if (sessions[num]) {
        try { await sessions[num].sock?.logout(); } catch {}
        delete sessions[num];
        try { fs.rmSync(path.join(SESSION_DIR, num), { recursive: true, force: true }); } catch {}
        try {
            if (process.env.MONGO_URI) {
                const col = await getMongoAuthCollection();
                await col.deleteMany({ $or: [{ sessionId: String(num) }, { _id: new RegExp(`^${String(num)}:`) }] });
            }
        } catch {}
        return ctx.reply(`Session ${num} removed.`);
    }
    ctx.reply("Session not found.");
});

tgBot.command("runtime", (ctx) => {
    const up = Math.floor((Date.now() - botStartTime) / 1000);
    ctx.reply(`Runtime: ${Math.floor(up / 3600)}h ${Math.floor((up % 3600) / 60)}m ${up % 60}s`);
});

tgBot.command("broadcast", async (ctx) => {
    if (ctx.from.id !== SUPREME_TELEGRAM_ID) return ctx.reply("Unauthorized.");
    const msg = ctx.message.text.split(" ").slice(1).join(" ");
    if (!msg) return ctx.reply("Usage: /broadcast Your message");
    let sent = 0;
    for (const [, wa] of Object.entries(sessions)) {
        if (!wa.connected || !wa.sock) continue;
        try {
            const groups = await wa.sock.groupFetchAllParticipating();
            for (const gid of Object.keys(groups)) {
                try { await wa.sock.sendMessage(gid, { text: msg }); sent++; } catch {}
            }
        } catch {}
    }
    ctx.reply(`Broadcast sent to ${sent} group(s).`);
});

async function startTelegramWithRetry(retries = 5, delayMs = 5000) {
    for (let i = 1; i <= retries; i++) {
        try {
            await tgBot.launch();
            console.log("✅ Telegram connected");
            return;
        } catch (err) {
            console.error(`⚠️ Telegram launch ${i}/${retries} failed:`, err.code || err.message);
            if (i < retries) await wait(delayMs);
        }
    }
    console.error("❌ Telegram gave up; WhatsApp continues.");
}

// ── Lecture timetable subsystem ──
const LECTURE_GROUP_JID = process.env.LECTURE_GROUP_JID || "";
const LECTURE_SESSION_ID = process.env.LECTURE_SESSION_ID || "";
const TIMETABLE_FILE = path.join(SESSION_DIR, "timetable.json");
const REMINDER_OFFSETS_MINS = [24, 10, 0];
const sentLectureReminders = new Set();
const DAY_NAMES = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
let _cachedLectureEntries = null;

function parseDayOfWeek(input) {
    if (input === undefined || input === null) return null;
    const s = String(input).trim().toLowerCase();
    if (/^[0-6]$/.test(s)) return Number(s);
    const map = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
    return s in map ? map[s] : null;
}

function readLocalTimetableFile() {
    try {
        fs.mkdirSync(path.dirname(TIMETABLE_FILE), { recursive: true });
        if (!fs.existsSync(TIMETABLE_FILE)) { fs.writeFileSync(TIMETABLE_FILE, "[]\n", "utf8"); return []; }
        const parsed = JSON.parse(fs.readFileSync(TIMETABLE_FILE, "utf8"));
        return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
}

function writeLocalTimetableFile(entries) {
    try {
        fs.mkdirSync(path.dirname(TIMETABLE_FILE), { recursive: true });
        fs.writeFileSync(TIMETABLE_FILE, JSON.stringify(entries, null, 2) + "\n", "utf8");
    } catch (err) { console.error("timetable write:", err.message); }
}

async function syncTimetableFromMongo() {
    if (!process.env.MONGO_URI) {
        _cachedLectureEntries = readLocalTimetableFile();
        return _cachedLectureEntries;
    }
    try {
        const db = await getMongoBotDb();
        const docs = await db.collection("lecture_timetable").find({}).sort({ order: 1, _id: 1 }).toArray();
        const entries = docs.map((d) => ({
            dayOfWeek: Number(d.dayOfWeek), startTime: String(d.startTime), course: String(d.course),
            title: String(d.title || ""), venue: String(d.venue || ""),
        }));
        _cachedLectureEntries = entries;
        writeLocalTimetableFile(entries);
        return entries;
    } catch (err) {
        console.error("Mongo timetable read:", err.message);
        if (!_cachedLectureEntries) _cachedLectureEntries = readLocalTimetableFile();
        return _cachedLectureEntries;
    }
}

async function saveLectureTimetable(entries) {
    const clean = entries.map((e, i) => ({
        order: i, dayOfWeek: Number(e.dayOfWeek), startTime: String(e.startTime),
        course: String(e.course), title: String(e.title || ""), venue: String(e.venue || ""),
    }));
    _cachedLectureEntries = clean.map(({ order, ...r }) => r);
    writeLocalTimetableFile(_cachedLectureEntries);
    if (process.env.MONGO_URI) {
        try {
            const db = await getMongoBotDb();
            const col = db.collection("lecture_timetable");
            await col.deleteMany({});
            if (clean.length > 0) await col.insertMany(clean);
        } catch (err) { console.error("Mongo timetable save:", err.message); }
    }
}

async function hasSentReminderKey(key) {
    if (sentLectureReminders.has(key)) return true;
    if (!process.env.MONGO_URI) return false;
    try {
        const db = await getMongoBotDb();
        const doc = await db.collection("sent_lecture_reminders").findOne({ _id: key });
        if (doc) { sentLectureReminders.add(key); return true; }
    } catch {}
    return false;
}
async function markSentReminderKey(key) {
    sentLectureReminders.add(key);
    if (!process.env.MONGO_URI) return;
    try {
        const db = await getMongoBotDb();
        await db.collection("sent_lecture_reminders").updateOne({ _id: key }, { $set: { _id: key, sentAt: new Date() } }, { upsert: true });
    } catch (err) { console.error("Mark sent:", err.message); }
}

function getLagosNowParts(nowMs = Date.now()) {
    const now = new Date(nowMs);
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(now);
    const map = {};
    for (const p of parts) if (p.type !== "literal") map[p.type] = p.value;
    const dayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const year = Number(map.year), month = Number(map.month), day = Number(map.day), hour = Number(map.hour), minute = Number(map.minute);
    return {
        nowMs, year, month, day,
        dateKey: `${map.year}-${map.month}-${map.day}`,
        dayOfWeek: dayMap[map.weekday],
        hour, minute, minutesOfDay: hour * 60 + minute,
        lagosClockMinutes: Math.floor(Date.UTC(year, month - 1, day, hour, minute, 0) / 60000),
    };
}

function getNextUpcomingLecture(timetable, nowMs = Date.now()) {
    const now = getLagosNowParts(nowMs);
    const baseMins = Math.floor(Date.UTC(now.year, now.month - 1, now.day, 0, 0, 0) / 60000);
    let best = null;
    for (const lec of timetable) {
        if (!lec?.startTime || !lec?.course) continue;
        const day = Number(lec.dayOfWeek);
        if (Number.isNaN(day) || day < 0 || day > 6) continue;
        const [h, m] = String(lec.startTime).split(":").map(Number);
        if (Number.isNaN(h) || Number.isNaN(m)) continue;
        const minsOfDay = h * 60 + m;
        let diff = (day - now.dayOfWeek + 7) % 7;
        if (diff === 0 && minsOfDay < now.minutesOfDay) diff = 7;
        const occMins = baseMins + diff * 1440 + minsOfDay;
        const minsUntilStart = occMins - now.lagosClockMinutes;
        if (!best || occMins < best.occMins) {
            const occDate = new Date(occMins * 60000);
            best = {
                lecture: lec, occMins, minsUntilStart,
                isoDate: occDate.toISOString().slice(0, 10),
                prettyDate: new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(occDate),
            };
        }
    }
    return best;
}

function formatLeadLabel(mins) {
    const n = Math.round(Number(mins));
    if (Number.isNaN(n) || n <= 0) return "Starting now!";
    if (n >= 1440) {
        const d = Math.floor(n / 1440), h = Math.floor((n % 1440) / 60);
        return h > 0 ? `${d} ${d === 1 ? "day" : "days"}, ${h}h to go` : `${d} ${d === 1 ? "day" : "days"} ahead`;
    }
    if (n >= 60) { const h = Math.floor(n / 60), m = n % 60; return m > 0 ? `${h} ${h === 1 ? "hour" : "hours"}, ${m}m to go` : `${h} ${h === 1 ? "hour" : "hours"} to go`; }
    return `${n} ${n === 1 ? "minute" : "minutes"} to go`;
}

function formatLectureMessage(lec, offsetOrMins, upcomingMeta = null) {
    const meta = upcomingMeta || getNextUpcomingLecture([lec], Date.now());
    const remaining = typeof meta?.minsUntilStart === "number" ? meta.minsUntilStart : offsetOrMins;
    const date = meta ? `${meta.prettyDate} (${meta.isoDate})` : (DAY_NAMES[lec.dayOfWeek] || lec.dayOfWeek);
    const venue = lec.venue ? `\n📍 Venue: ${lec.venue}` : "";
    const title = lec.title ? ` — ${lec.title}` : "";
    return `📚 *LECTURE REMINDER* (${formatLeadLabel(remaining)})\n━━━━━━━━━━━━━━━━━━\n📖 Course: *${lec.course}*${title}\n📆 Date: *${date}*\n🕒 Time: *${lec.startTime} WAT*${venue}\n━━━━━━━━━━━━━━━━━━\n📢 @everyone — Get ready!`;
}

function getLectureSenderSession() {
    if (LECTURE_SESSION_ID) {
        const s = sessions[LECTURE_SESSION_ID];
        return s?.connected && s?.sock ? s : null;
    }
    return Object.values(sessions).find((s) => s && s.connected && s.sock) || null;
}

async function sendGroupLectureReminder(targetWa, groupJid, lec, offsetOrMins, upcomingMeta = null) {
    const payload = { text: formatLectureMessage(lec, offsetOrMins, upcomingMeta) };
    if (groupJid.endsWith("@g.us")) {
        try {
            const meta = await targetWa.sock.groupMetadata(groupJid);
            const members = (meta?.participants || []).map((p) => p.id).filter(Boolean);
            if (members.length > 0) payload.mentions = members;
        } catch (err) { console.error("Group meta:", err.message); }
    }
    await targetWa.sock.sendMessage(groupJid, payload);
}

async function checkLectureReminders() {
    if (!LECTURE_GROUP_JID) return;
    const target = getLectureSenderSession();
    if (!target) return;
    const list = await syncTimetableFromMongo();
    if (!list.length) return;
    const nextUp = getNextUpcomingLecture(list, Date.now());
    if (!nextUp) return;
    const { lecture: lec, minsUntilStart, isoDate } = nextUp;

    // Single unified loop — no "soon" overlap. Catch-up window prevents missed reminders.
    for (const offset of REMINDER_OFFSETS_MINS) {
        if (minsUntilStart <= offset && minsUntilStart > offset - 5) {
            const key = `${isoDate}:${lec.course}:${lec.startTime}:${offset}`;
            if (await hasSentReminderKey(key)) continue;
            try {
                await sendGroupLectureReminder(target, LECTURE_GROUP_JID, lec, minsUntilStart, nextUp);
                await markSentReminderKey(key);
            } catch (err) { console.error("Send reminder:", err.message); }
        }
    }
    if (sentLectureReminders.size > 500) {
        const toDelete = [...sentLectureReminders].slice(0, 100);
        for (const k of toDelete) sentLectureReminders.delete(k);
    }
}

// ── Boot ──
syncTimetableFromMongo().catch(() => {});
setInterval(() => { checkLectureReminders().catch(console.error); }, 60 * 1000);

restoreSessions();
restoreSessionsFromMongo().catch((err) => console.error("Mongo restore:", err.message || err));
startTelegramWithRetry();

// ── Process handlers ──
process.on("uncaughtException", (err) => {
    console.error("[uncaughtException]", err);
    // Don't exit — bot should survive transient errors
});
let _rejCount = 0;
process.on("unhandledRejection", (err) => {
    console.error("[unhandledRejection]", err);
    if (++_rejCount > 200) { console.error("Too many rejections, exiting"); process.exit(1); }
});

console.log("Godstrike Bot running...");
