require("dotenv").config();
const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  PermissionFlagsBits
} = require("discord.js");
const mongoose = require("mongoose");
const crypto = require("crypto");
const os = require("os");

// Printed in logs so you can tell which machine/process handled a command
const INSTANCE = `${os.hostname()}:${process.pid}`;

// =====================
// ENV CONFIG
// =====================
const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const GUILD_ID = process.env.DISCORD_GUILD_ID || "";
const MONGODB_URI = process.env.MONGODB_URI;
const BACKEND_URL = (
  process.env.BACKEND_URL || "https://serverbokhub-kpbp.vercel.app"
).replace(/\/$/, "");
const PREMIUM_ROLE_ID = (process.env.PREMIUM_ROLE_ID || "").trim();
const FREE_KEY_URL = (process.env.FREE_KEY_URL || "").trim();
const PAYPAL_EMAIL = (
  process.env.PAYPAL_EMAIL || "azkafajril015@gmail.com"
).trim();
const ADMIN_USER_IDS = (process.env.DISCORD_ADMIN_IDS || "")
  .split(",")
  .map((x) => x.trim())
  .filter(Boolean);
const ADMIN_ROLE_IDS = (process.env.DISCORD_ADMIN_ROLE_IDS || "")
  .split(",")
  .map((x) => x.trim())
  .filter(Boolean);

const LOADER =
  'loadstring(game:HttpGet("https://raw.githubusercontent.com/AzkaFajril/123123213/refs/heads/main/rbx.lua"))()';
const RESET_URL = "https://bokhub.vercel.app/reset";

// Supported games shown on the panel (working: true = 🟢, false = 🔴)
const GAMES = [
  { name: "ABOVE", working: true },
  { name: "MM2", working: true },
  { name: "BLADE BALL", working: false },
  { name: "Throw Food For Animals", working: true },
  { name: "Break and Steal an Egg", working: true }
];

// HWID limit: 0 = unlimited (same meaning as the backend). Old keys stored as 9999 still show as Unlimited.
const UNLIMITED_DEVICES = 0;
const LIFETIME_DATE = new Date("2099-12-31T23:59:59.999Z");

// =====================
// MONGOOSE MODEL (SYNCED WITH BACKEND)
// =====================
const keySchema = new mongoose.Schema(
  {
    keyString: { type: String, required: true, unique: true, trim: true },
    type: { type: String, enum: ["free", "premium"], default: "free" },
    source: {
      type: String,
      enum: ["checkpoint", "premium", "admin", "purchase"],
      default: "checkpoint"
    },
    durationHours: { type: Number, required: true, default: 6 },
    checkpointsRequired: { type: Number, default: 0 },
    checkpointsCompleted: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true },
    plan: { type: String, default: null },
    ownerName: { type: String, default: null },
    hwidResetAt: { type: Date, default: null },
    clientId: { type: String, default: null },
    hwid: { type: String, default: null },
    hwids: { type: [String], default: [] },
    maxDevices: { type: Number, default: 1, min: 0 },
    hwidResetCount: { type: Number, default: 0 },
    hwidSeen: {
      type: [new mongoose.Schema({ hwid: String, at: Date }, { _id: false })],
      default: []
    },
    hwidSwaps: { type: [Date], default: [] },
    pendingToken: { type: String, default: null },
    pendingAt: { type: Date, default: null }
  },
  { timestamps: true }
);
const Key = mongoose.models.Key || mongoose.model("Key", keySchema);

// Giveaways are stored in their own collection (does not affect the backend)
const giveawaySchema = new mongoose.Schema(
  {
    guildId: { type: String, required: true },
    channelId: { type: String, required: true },
    messageId: { type: String, required: true, index: true },
    hostId: { type: String, required: true },
    keyType: { type: String, enum: ["free", "premium"], required: true },
    durationInput: { type: String, required: true },
    maxDevices: { type: Number, default: 1 },
    winnersCount: { type: Number, default: 1 },
    entrants: { type: [String], default: [] },
    endsAt: { type: Date, required: true },
    ended: { type: Boolean, default: false }
  },
  { timestamps: true }
);
const Giveaway =
  mongoose.models.Giveaway || mongoose.model("Giveaway", giveawaySchema);

// =====================
// HELPERS
// =====================
const UNIT_MS = {
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
  w: 7 * 24 * 60 * 60 * 1000,
  mo: 30 * 24 * 60 * 60 * 1000,
  y: 365 * 24 * 60 * 60 * 1000
};

// Accepted unit spellings (English + Indonesian), mapped to the short unit.
// "m" means MINUTES. Use "mo" or "bulan" for months.
const UNIT_ALIASES = new Map(
  Object.entries({
    m: ["m", "min", "mins", "minute", "minutes", "menit"],
    h: ["h", "hr", "hrs", "hour", "hours", "jam"],
    d: ["d", "day", "days", "hari"],
    w: ["w", "week", "weeks", "minggu"],
    mo: ["mo", "month", "months", "bulan", "bln"],
    y: ["y", "year", "years", "tahun"]
  }).flatMap(([unit, names]) => names.map((name) => [name, unit]))
);

/**
 * Parses free-form duration input.
 * Examples: "30d", "12h", "90m", "2w", "6mo", "1y", "lifetime", "permanent"
 * A bare number (e.g. "30") is treated as days.
 * Returns { lifetime, ms, label, plan } or null if invalid.
 */
function parseDuration(input) {
  const raw = String(input || "").trim().toLowerCase();
  if (!raw) return null;

  if (["lifetime", "life", "permanent", "permanen", "perm", "forever"].includes(raw)) {
    return { lifetime: true, ms: null, label: "Lifetime", plan: "lifetime" };
  }

  const match = raw.match(/^(\d+(?:[.,]\d+)?)\s*([a-z]+)?$/);
  if (!match) return null;

  const amount = parseFloat(match[1].replace(",", "."));
  const unit = match[2] ? UNIT_ALIASES.get(match[2]) : "d";
  if (!unit || !(amount > 0)) return null;

  const ms = amount * UNIT_MS[unit];
  if (Date.now() + ms >= LIFETIME_DATE.getTime()) {
    return { lifetime: true, ms: null, label: "Lifetime", plan: "lifetime" };
  }

  const names = {
    m: "minute(s)",
    h: "hour(s)",
    d: "day(s)",
    w: "week(s)",
    mo: "month(s)",
    y: "year(s)"
  };
  return {
    lifetime: false,
    ms,
    label: `${amount} ${names[unit]}`,
    plan: `${amount}${unit}`
  };
}

function formatDevices(n) {
  return n === 0 || n >= 9999 ? "Unlimited" : String(n);
}

function isAdmin(interaction) {
  if (ADMIN_USER_IDS.includes(interaction.user.id)) return true;
  if (!interaction.inGuild()) return false;
  return (
    interaction.member?.roles?.cache?.some((role) =>
      ADMIN_ROLE_IDS.includes(role.id)
    ) || false
  );
}

function makeKey(type = "premium") {
  const prefix = type === "free" ? "BOKHUB-FREE" : "BOKHUB-PREM";
  return `${prefix}-${crypto.randomBytes(10).toString("hex").toUpperCase()}`;
}

function typeLabel(type) {
  return type === "premium" ? "Premium" : "Free";
}

function expiryText(duration, expiresAt) {
  return duration.lifetime
    ? "Never (Lifetime)"
    : `<t:${Math.floor(expiresAt.getTime() / 1000)}:F>`;
}

// Creates a key in the database and links it to a Discord user
async function createKeyDoc({ type, duration, maxDevices, target }) {
  const expiresAt = duration.lifetime
    ? LIFETIME_DATE
    : new Date(Date.now() + duration.ms);
  const durationHours = duration.lifetime
    ? 0
    : Math.max(1, Math.round(duration.ms / (60 * 60 * 1000)));
  const keyString = makeKey(type);

  await new Key({
    keyString,
    type,
    source: "admin",
    plan: duration.plan,
    ownerName: target.username,
    durationHours,
    checkpointsRequired: 0,
    checkpointsCompleted: 0,
    expiresAt,
    clientId: `discord:${target.id}`,
    hwid: null,
    hwids: [],
    maxDevices
  }).save();

  return { keyString, expiresAt };
}

function buildKeyDmEmbed({ type, keyString, duration, maxDevices, expiresAt }) {
  return new EmbedBuilder()
    .setColor(type === "premium" ? 0x22c55e : 0x3b82f6)
    .setTitle(`BOKHUB ${typeLabel(type)} Key`)
    .setDescription(`Your ${typeLabel(type)} Key has been created.`)
    .addFields(
      { name: "Key", value: `\`\`\`${keyString}\`\`\`` },
      { name: "Type", value: typeLabel(type), inline: true },
      { name: "Duration", value: duration.label, inline: true },
      { name: "HWID Limit", value: formatDevices(maxDevices), inline: true },
      { name: "Expires", value: expiryText(duration, expiresAt) }
    )
    .setFooter({ text: "Do not share your key with anyone." });
}

async function grantPremiumRole(guild, userId, roleId, fallbackMember = null) {
  if (!guild) {
    return {
      granted: false,
      reason: "Role not given: this command must be used inside the server."
    };
  }
  if (!roleId) {
    return {
      granted: false,
      reason: "Role not given: PREMIUM_ROLE_ID is not set in .env."
    };
  }
  if (!/^\d{17,20}$/.test(roleId)) {
    return {
      granted: false,
      reason: `Role not given: PREMIUM_ROLE_ID ("${roleId}") is not a valid role ID.`
    };
  }
  if (guild.ownerId === userId) {
    return {
      granted: false,
      reason:
        "Role not given: the target is the Server Owner, and Discord does not allow bots to change the owner's roles. Test with another member."
    };
  }

  try {
    // Check the role exists
    const role =
      guild.roles.cache.get(roleId) ||
      (await guild.roles.fetch(roleId).catch(() => null));
    if (!role) {
      return {
        granted: false,
        reason:
          "Role not given: the Premium role was not found in this server (check PREMIUM_ROLE_ID)."
      };
    }
    if (role.managed) {
      return {
        granted: false,
        reason:
          "Role not given: this role is managed by an integration and cannot be assigned manually."
      };
    }

    // Check the bot's own permissions and role position
    const me = guild.members.me || (await guild.members.fetchMe());
    if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) {
      return {
        granted: false,
        reason:
          "Role not given: the bot is missing the **Manage Roles** permission."
      };
    }
    if (role.position >= me.roles.highest.position) {
      return {
        granted: false,
        reason:
          "Role not given: the bot's highest role must be **above** the Premium role (Server Settings → Roles → drag the bot role up)."
      };
    }

    // Find the member
    let member =
      guild.members.cache.get(userId) ||
      (fallbackMember && fallbackMember.id === userId ? fallbackMember : null);
    if (!member) {
      member = await guild.members.fetch(userId).catch(() => null);
    }
    if (!member) {
      return {
        granted: false,
        reason: "Role not given: member not found in this server."
      };
    }
    if (member.user?.bot) {
      return {
        granted: false,
        reason: "Role not given: the target is a bot."
      };
    }
    if (member.roles.cache.has(roleId)) {
      return {
        granted: true,
        reason: `Member already has <@&${roleId}>.`
      };
    }
    if (member.roles.highest.position >= me.roles.highest.position) {
      return {
        granted: false,
        reason:
          "Role not given: the member's highest role is above or equal to the bot's role."
      };
    }

    await member.roles.add(roleId, "BOKHUB Premium key");
    return { granted: true, reason: `Role <@&${roleId}> was given.` };
  } catch (err) {
    console.error("Grant role error:", err);
    if (err?.code === 50013) {
      return {
        granted: false,
        reason:
          "Role not given (Missing Permissions 50013): make sure the bot has Manage Roles and its role is above the target role."
      };
    }
    return {
      granted: false,
      reason: `Role not given: ${err?.message || "unknown error"}.`
    };
  }
}

function buildPriceEmbed() {
  return new EmbedBuilder()
    .setColor(0xf5b942)
    .setTitle("BOKHUB PREMIUM KEY — ALL GAMES")
    .setDescription(
      [
        "7 Days — $1.00",
        "30 Days — $2.50",
        "Lifetime — $5.00",
        "",
        "Contact an admin to purchase and activate."
      ].join("\n")
    );
}

// Payment methods embed (used by /payment and the panel's Payment button)
function buildPaymentEmbed() {
  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle("💳 PAYMENT METHODS")
    .addFields(
      {
        name: "🅿️ PayPal",
        value: [
          `• Email: ${PAYPAL_EMAIL}`,
          "• ⚠️ Must be sent via **Friends & Family**! If not sent as Friends & Family (and fees/tax apply), the key will not be provided unless you cover the tax/fee."
        ].join("\n")
      },
      {
        name: "🪙 Crypto",
        value: [
          "• Accepted: **LTC** (Litecoin) & **SOL** (Solana)",
          "• DM or open a ticket to request the latest wallet address."
        ].join("\n")
      },
      {
        name: "🇮🇩 Indonesian E-Wallets (DANA / GoPay / ShopeePay)",
        value: [
          "• Accepted: **DANA**, **GoPay**, & **ShopeePay**",
          "• DM or open a ticket to request the payment number / QR code (confirm IDR rate & any transfer/admin fee first)."
        ].join("\n")
      },
      {
        name: "🎁 Gift Cards",
        value:
          "• Accepted (please confirm accepted gift card types and amounts before sending)."
      },
      {
        name: "🛡️ Security Warning",
        value:
          "• Do **NOT** transfer or send payment to any other email, wallet address, account, or person besides the official details above/confirmed directly by me. I am not responsible for payments sent elsewhere."
      },
      {
        name: "📌 Note",
        value:
          "• Send your payment proof (screenshot + transaction ID / TX hash) after paying so your key can be delivered faster."
      }
    )
    .setFooter({ text: "BOKHUB · Payment" });
}

function buildGiveawayEmbed(g, entries) {
  const duration = parseDuration(g.durationInput);
  const endsUnix = Math.floor(new Date(g.endsAt).getTime() / 1000);
  return new EmbedBuilder()
    .setColor(0xf5b942)
    .setTitle("🎉 BOKHUB Giveaway")
    .setDescription(
      [
        `**Prize:** ${typeLabel(g.keyType)} Key — ${duration ? duration.label : g.durationInput}`,
        `**HWID limit:** ${formatDevices(g.maxDevices)}`,
        `**Winners:** ${g.winnersCount}`,
        `**Entries:** ${entries}`,
        `**Ends:** <t:${endsUnix}:R> (<t:${endsUnix}:F>)`,
        `**Hosted by:** <@${g.hostId}>`,
        "",
        "Press the button below to enter!"
      ].join("\n")
    )
    .setFooter({ text: "BOKHUB · Giveaway" });
}

// Updates the entry counter on the giveaway message (batched to avoid rate limits)
const entryUpdateTimers = new Map();
function scheduleEntryUpdate(messageId) {
  if (entryUpdateTimers.has(messageId)) return;
  entryUpdateTimers.set(
    messageId,
    setTimeout(async () => {
      entryUpdateTimers.delete(messageId);
      try {
        const g = await Giveaway.findOne({ messageId });
        if (!g || g.ended) return;
        const channel = await client.channels
          .fetch(g.channelId)
          .catch(() => null);
        const message = channel
          ? await channel.messages.fetch(g.messageId).catch(() => null)
          : null;
        if (message) {
          await message.edit({
            embeds: [buildGiveawayEmbed(g, g.entrants.length)]
          });
        }
      } catch (err) {
        console.error("Entry counter update error:", err);
      }
    }, 3000)
  );
}

function buildPanelMessage() {
  const embed = new EmbedBuilder()
    .setColor(0x22c55e)
    .setTitle("BOKHUB Control Panel")
    .setDescription(
      [
        "💰 Price shows the Premium plans, 💳 Payment shows how to pay, 📜 Get Script shows the loader, 👤 Get Role gives your Premium role.",
        "⚙️ Reset HWID unlocks your key for a new device, 📊 Get Stats shows your keys and time left.",
        "",
        "**BOKHUB Script — Supported Games**",
        ...GAMES.map((g) => `${g.working ? "🟢" : "🔴"} ${g.name}`),
        "",
        "🟢 Working · 🔴 Not working",
        ...(FREE_KEY_URL
          ? ["", `No key yet? Get a free one at ${FREE_KEY_URL}`]
          : [])
      ].join("\n")
    )
    .setFooter({ text: "BOKHUB · Control Panel" });

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("panel_price")
      .setLabel("Price")
      .setEmoji("💰")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("panel_script")
      .setLabel("Get Script")
      .setEmoji("📜")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("panel_role")
      .setLabel("Get Role")
      .setEmoji("👤")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("panel_reset")
      .setLabel("Reset HWID")
      .setEmoji("⚙️")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("panel_stats")
      .setLabel("Get Stats")
      .setEmoji("📊")
      .setStyle(ButtonStyle.Secondary)
  );

  // Second row: Payment button (+ free key link if configured)
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("panel_payment")
      .setLabel("Payment")
      .setEmoji("💳")
      .setStyle(ButtonStyle.Primary)
  );
  if (FREE_KEY_URL) {
    row2.addComponents(
      new ButtonBuilder()
        .setLabel("Get a free key")
        .setEmoji("🌐")
        .setStyle(ButtonStyle.Link)
        .setURL(FREE_KEY_URL)
    );
  }

  return { embeds: [embed], components: [row1, row2] };
}

// =====================
// /value : DATA CACHE + LIVE SEARCH
// =====================
const VALUES_URL = "https://abovevalues.com/values.json";
const VALUES_SITE = "https://abovevalues.com/";
const VALUES_REFRESH_MS = 10 * 60 * 1000; // refresh the cache every 10 minutes
const NOT_FOUND_VALUE = "__not_found__";
const NOT_LOADED_VALUE = "__not_loaded__";

const valuesCache = { items: [], byId: new Map(), updated: null };
let valuesLoading = null;

// Returns true on success. On failure the old cache (if any) stays in use.
function loadValues() {
  if (valuesLoading) return valuesLoading;
  valuesLoading = (async () => {
    try {
      const res = await fetch(VALUES_URL, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(15000)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data.items)) throw new Error("Invalid values.json format");

      const items = data.items
        .filter((i) => i && i.id && i.name)
        .map((i) => ({
          ...i,
          _name: String(i.name).toLowerCase(),
          _id: String(i.id).toLowerCase(),
          _category: String(i.category || "").toLowerCase()
        }));

      valuesCache.items = items;
      valuesCache.byId = new Map(items.map((i) => [i.id, i]));
      valuesCache.updated = data.updated || null;
      console.log(`[${INSTANCE}] values.json loaded: ${items.length} items`);
      return true;
    } catch (err) {
      console.error(`[${INSTANCE}] Failed to load values.json:`, err.message);
      return false;
    } finally {
      valuesLoading = null;
    }
  })();
  return valuesLoading;
}

function isSubsequence(q, text) {
  let i = 0;
  for (const ch of text) if (ch === q[i] && ++i === q.length) return true;
  return false;
}

// Lower score = more relevant
function searchValues(query, limit = 25) {
  const q = String(query || "").trim().toLowerCase();
  const items = valuesCache.items;

  if (!q) {
    return [...items]
      .sort((a, b) => (b.value || 0) - (a.value || 0))
      .slice(0, limit);
  }

  const scored = [];
  for (const it of items) {
    let score = null;
    if (it._name === q) score = 0;
    else if (it._name.startsWith(q)) score = 1;
    else if (it._name.split(/[\s\-_']+/).some((w) => w.startsWith(q))) score = 2;
    else if (it._name.includes(q)) score = 3;
    else if (it._id.includes(q) || it._category.includes(q)) score = 4;
    else if (q.length >= 3 && isSubsequence(q, it._name)) score = 5;
    if (score !== null) scored.push({ it, score });
  }

  scored.sort(
    (a, b) =>
      a.score - b.score ||
      (b.it.value || 0) - (a.it.value || 0) ||
      a.it.name.localeCompare(b.it.name)
  );
  return scored.slice(0, limit).map((s) => s.it);
}

const fmtNum = (n) =>
  typeof n === "number" ? n.toLocaleString("en-US") : "—";

function buildValueEmbed(it) {
  const hist = Array.isArray(it.history) ? it.history : [];
  let trend = "—";
  if (hist.length >= 2) {
    const last = hist[hist.length - 1];
    const prev = hist[hist.length - 2];
    if (prev.v > 0) {
      const pct = ((last.v - prev.v) / prev.v) * 100;
      trend = `${pct > 0 ? "📈 +" : pct < 0 ? "📉 " : "➖ "}${pct.toFixed(1)}% (${prev.d} → ${last.d})`;
    }
  }

  const m = it.market || {};
  const fields = [
    { name: "Value", value: `**${fmtNum(it.value)}** coins`, inline: true },
    { name: "Demand", value: `${it.demand ?? "—"}/10`, inline: true },
    { name: "Category", value: it.category || "—", inline: true },
    { name: "Buy (machines pay)", value: fmtNum(m.buy), inline: true },
    { name: "Sell (machines charge)", value: fmtNum(m.sell), inline: true },
    {
      name: "Range",
      value: it.range ? `${fmtNum(it.range.low)} – ${fmtNum(it.range.high)}` : "—",
      inline: true
    },
    { name: "Trend", value: trend, inline: false }
  ];

  if (it.source) {
    fields.push({ name: "Source", value: String(it.source).slice(0, 1024) });
  }

  if (it.recipe?.ingredients?.length) {
    const ing = it.recipe.ingredients
      .map((r) => `${r.qty}× ${valuesCache.byId.get(r.id)?.name || r.id}`)
      .join(", ");
    fields.push({
      name: `Recipe (${it.recipe.station}${it.recipe.seconds ? `, ${it.recipe.seconds}s` : ""})`,
      value: ing.slice(0, 1024)
    });
  }

  if (it.note) {
    fields.push({ name: "Note", value: String(it.note).slice(0, 1024) });
  }

  const embed = new EmbedBuilder()
    .setColor(0xf5b942)
    .setTitle(`${it.name} — Value`)
    .addFields(fields)
    .setFooter({
      text: `ABOVE Values · updated ${valuesCache.updated || "unknown"}${it.verified ? " · verified" : ""}`
    });

  if (it.icon) {
    try {
      embed.setThumbnail(new URL(it.icon, VALUES_SITE).href);
    } catch {
      /* ignore invalid icon path */
    }
  }
  return embed;
}

// =====================
// SLASH COMMANDS
// =====================
const commands = [
  new SlashCommandBuilder()
    .setName("panel")
    .setDescription("Send the BOKHUB Control Panel (admin only)"),

  new SlashCommandBuilder()
    .setName("payment")
    .setDescription("Send the Payment Methods message to this channel (admin only)"),

  new SlashCommandBuilder()
    .setName("getscript")
    .setDescription("Show the Roblox script loader"),

  new SlashCommandBuilder()
    .setName("reset")
    .setDescription("Open the HWID reset page"),

  new SlashCommandBuilder()
    .setName("price")
    .setDescription("View BOKHUB Premium Key prices"),

  new SlashCommandBuilder()
    .setName("help")
    .setDescription("View the list of bot commands"),

  new SlashCommandBuilder()
    .setName("value")
    .setDescription("Check the value of an item")
    .addStringOption((option) =>
      option
        .setName("item")
        .setDescription("Start typing an item name…")
        .setRequired(true)
        .setAutocomplete(true)
    ),

  new SlashCommandBuilder()
    .setName("keyprem")
    .setDescription("Generate a Premium Key and give the role (admin only)")
    .addUserOption((option) =>
      option
        .setName("user")
        .setDescription("Member who receives the key & role")
        .setRequired(true)
    )
    .addStringOption((option) =>
      option
        .setName("duration")
        .setDescription(
          "Any duration: 30d, 12h, 90m, 2w, 6mo, 1y — or 'lifetime' for permanent"
        )
        .setRequired(true)
    )
    .addIntegerOption((option) =>
      option
        .setName("hwid")
        .setDescription("Devices allowed (0 = unlimited)")
        .setRequired(true)
        .setMinValue(0)
        .setMaxValue(9999)
    ),

  new SlashCommandBuilder()
    .setName("freekey")
    .setDescription("Generate a Free Key (no role is given) (admin only)")
    .addUserOption((option) =>
      option
        .setName("user")
        .setDescription("Member who receives the key")
        .setRequired(true)
    )
    .addStringOption((option) =>
      option
        .setName("duration")
        .setDescription("6h, 1d, 7d, 1mo or lifetime (30m = 30 minutes)")
        .setRequired(true)
    )
    .addIntegerOption((option) =>
      option
        .setName("hwid")
        .setDescription("Devices allowed (0 = unlimited, default 1)")
        .setRequired(false)
        .setMinValue(0)
        .setMaxValue(9999)
    ),

  new SlashCommandBuilder()
    .setName("addkey")
    .setDescription("Link an existing key to a Discord member (admin only)")
    .addUserOption((option) =>
      option
        .setName("user")
        .setDescription("Member who will own the key")
        .setRequired(true)
    )
    .addStringOption((option) =>
      option
        .setName("key")
        .setDescription("The existing key (e.g. BOKHUB-PREM-...)")
        .setRequired(true)
    )
    .addBooleanOption((option) =>
      option
        .setName("overwrite")
        .setDescription(
          "Replace the owner if the key is already linked to someone else"
        )
        .setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName("giveaway")
    .setDescription("Start a key giveaway (admin only)")
    .addStringOption((option) =>
      option
        .setName("type")
        .setDescription("Key type to give away")
        .setRequired(true)
        .addChoices(
          { name: "Premium Key", value: "premium" },
          { name: "Free Key", value: "free" }
        )
    )
    .addStringOption((option) =>
      option
        .setName("duration")
        .setDescription("Key duration: 7d, 30d, 12h — or 'lifetime'")
        .setRequired(true)
    )
    .addStringOption((option) =>
      option
        .setName("ends_in")
        .setDescription("How long the giveaway runs: 30m, 1h, 1d, 3d")
        .setRequired(true)
    )
    .addIntegerOption((option) =>
      option
        .setName("winners")
        .setDescription("Number of winners (default 1)")
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(20)
    )
    .addIntegerOption((option) =>
      option
        .setName("hwid")
        .setDescription("Devices allowed per key (0 = unlimited, default 1)")
        .setRequired(false)
        .setMinValue(0)
        .setMaxValue(9999)
    ),

  new SlashCommandBuilder()
    .setName("editkey")
    .setDescription("View or edit a key: time, HWID limit, name (admin only)")
    .addStringOption((option) =>
      option
        .setName("key")
        .setDescription("The current key (e.g. BOKHUB-PREM-...)")
        .setRequired(true)
    )
    .addStringOption((option) =>
      option
        .setName("duration")
        .setDescription("SET new time counted from now: 7d, 30d, 12h or lifetime")
        .setRequired(false)
    )
    .addStringOption((option) =>
      option
        .setName("add_time")
        .setDescription("ADD time to the current expiry: 7d, 12h, 1mo")
        .setRequired(false)
    )
    .addIntegerOption((option) =>
      option
        .setName("hwid")
        .setDescription("New device limit (0 = unlimited)")
        .setRequired(false)
        .setMinValue(0)
        .setMaxValue(9999)
    )
    .addBooleanOption((option) =>
      option
        .setName("reset_devices")
        .setDescription("Clear all linked devices (HWID reset)")
        .setRequired(false)
    )
    .addStringOption((option) =>
      option
        .setName("new_name")
        .setDescription("Rename the key (4-64 chars: letters, numbers, - and _)")
        .setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName("infoprem")
    .setDescription("List all Premium keys: Discord name, HWID, duration, key (admin only)")
    .addBooleanOption((option) =>
      option
        .setName("expired")
        .setDescription("Also include expired keys (default: active only)")
        .setRequired(false)
    )
].map((command) => command.toJSON());

async function registerCommands() {
  const rest = new REST({ version: "10" }).setToken(TOKEN);
  const route = GUILD_ID
    ? Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID)
    : Routes.applicationCommands(CLIENT_ID);
  await rest.put(route, { body: commands });
  console.log(`Slash commands registered (${GUILD_ID ? "guild" : "global"}).`);
}

// =====================
// DISCORD CLIENT & HANDLERS
// =====================
const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

// Without these, one failed reply or a network hiccup can crash the whole bot
client.on("error", (err) => console.error(`[${INSTANCE}] Client error:`, err));
process.on("unhandledRejection", (err) =>
  console.error(`[${INSTANCE}] Unhandled rejection:`, err)
);
mongoose.connection.on("disconnected", () =>
  console.warn(`[${INSTANCE}] MongoDB disconnected.`)
);
mongoose.connection.on("reconnected", () =>
  console.log(`[${INSTANCE}] MongoDB reconnected.`)
);

client.once("clientReady", () => {
  console.log(`Bot online as ${client.user.tag} [${INSTANCE}]`);
  console.log(`Database: ${mongoose.connection.name}`);
  checkGiveaways();
  setInterval(checkGiveaways, 15 * 1000);
  setInterval(loadValues, VALUES_REFRESH_MS);
});

client.on("interactionCreate", async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === "panel") {
        if (!isAdmin(interaction)) {
          return interaction.reply({
            content: "You don't have permission to use this command.",
            flags: MessageFlags.Ephemeral
          });
        }

        if (!interaction.channel) {
          return interaction.reply({
            content: "Channel not found.",
            flags: MessageFlags.Ephemeral
          });
        }
        await interaction.reply({
          content: "Panel sent successfully.",
          flags: MessageFlags.Ephemeral
        });
        return interaction.channel.send(buildPanelMessage());
      }

      // ---- /payment : admin sends the Payment Methods message to the channel ----
      if (interaction.commandName === "payment") {
        if (!isAdmin(interaction)) {
          return interaction.reply({
            content: "You don't have permission to use this command.",
            flags: MessageFlags.Ephemeral
          });
        }
        if (!interaction.channel) {
          return interaction.reply({
            content: "Channel not found.",
            flags: MessageFlags.Ephemeral
          });
        }
        await interaction.reply({
          content: "Payment methods sent successfully.",
          flags: MessageFlags.Ephemeral
        });
        return interaction.channel.send({ embeds: [buildPaymentEmbed()] });
      }

      if (interaction.commandName === "getscript") {
        const embed = new EmbedBuilder()
          .setColor(0x8b5cf6)
          .setTitle("BOKHUB | Script Loader")
          .setDescription(
            "Copy the loader below and run it in a compatible Roblox environment."
          )
          .addFields({ name: "Loader", value: `\`\`\`lua\n${LOADER}\n\`\`\`` })
          .setFooter({ text: "Use an active Premium Key." });
        return interaction.reply({
          embeds: [embed],
          flags: MessageFlags.Ephemeral
        });
      }

      if (interaction.commandName === "reset") {
        return interaction.reply({
          content: `**BOKHUB HWID Reset**\nOpen this page: ${RESET_URL}`,
          flags: MessageFlags.Ephemeral
        });
      }

      if (interaction.commandName === "price") {
        return interaction.reply({ embeds: [buildPriceEmbed()] });
      }

      if (interaction.commandName === "help") {
        return interaction.reply({
          content: [
            "**BOKHUB BOT COMMANDS**",
            "`/panel` — Send the control panel (admin)",
            "`/payment` — Send the payment methods message (admin)",
            "`/getscript` — Show the loader",
            "`/price` — View Premium prices",
            "`/value` — Check an item's value (live search)",
            "`/reset` — Reset HWID",
            "`/help` — List of commands",
            "`/keyprem` — Generate a Premium key & give the role (admin)",
            "`/freekey` — Generate a Free key, no role (admin)",
            "`/addkey` — Link an existing key to a Discord member (admin)",
            "`/giveaway` — Start a key giveaway, key only, no role (admin)",
            "`/editkey` — View/edit a key: time, HWID limit, name (admin)",
            "`/infoprem` — List all Premium keys with owner, HWID & duration (admin)"
          ].join("\n"),
          flags: MessageFlags.Ephemeral
        });
      }

      if (interaction.commandName === "keyprem") {
        if (!isAdmin(interaction)) {
          return interaction.reply({
            content: "You don't have permission to use this command.",
            flags: MessageFlags.Ephemeral
          });
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const durationInput = interaction.options.getString("duration", true);
        const hwidInput = interaction.options.getInteger("hwid", true);
        const target = interaction.options.getUser("user", true);
        const targetMember = interaction.options.getMember("user");
        const duration = parseDuration(durationInput);
        if (!duration) {
          return interaction.editReply(
            "Invalid duration. Use e.g. `30d`, `12h`, `90m`, `2w`, `6mo`, `1y` or `lifetime`."
          );
        }

        const maxDevices = hwidInput === 0 ? UNLIMITED_DEVICES : hwidInput;
        const expiresAt = duration.lifetime
          ? LIFETIME_DATE
          : new Date(Date.now() + duration.ms);
        const durationHours = duration.lifetime
          ? 0
          : Math.max(1, Math.round(duration.ms / (60 * 60 * 1000)));
        const keyString = makeKey();

        const keyDoc = new Key({
          keyString,
          type: "premium",
          source: "admin",
          plan: duration.plan,
          ownerName: target.username,
          durationHours,
          checkpointsRequired: 0,
          checkpointsCompleted: 0,
          expiresAt,
          clientId: `discord:${target.id}`,
          hwid: null,
          hwids: [],
          maxDevices
        });
        await keyDoc.save();

        // /keyprem tetap memberikan role langsung
        const roleResult = await grantPremiumRole(
          interaction.guild,
          target.id,
          PREMIUM_ROLE_ID,
          targetMember
        );

        const dmEmbed = new EmbedBuilder()
          .setColor(0x22c55e)
          .setTitle("BOKHUB Premium Key")
          .setDescription("Your Premium Key has been created.")
          .addFields(
            { name: "Key", value: `\`\`\`${keyString}\`\`\`` },
            { name: "Duration", value: duration.label, inline: true },
            {
              name: "HWID Limit",
              value: formatDevices(maxDevices),
              inline: true
            },
            {
              name: "Expires",
              value: duration.lifetime
                ? "Never (Lifetime)"
                : `<t:${Math.floor(expiresAt.getTime() / 1000)}:F>`,
              inline: false
            }
          )
          .setFooter({ text: "Do not share your key with anyone." });

        let dmSent = !target.bot;
        if (dmSent) {
          try {
            await target.send({ embeds: [dmEmbed] });
          } catch {
            dmSent = false;
          }
        }

        const result = [
          `Premium Key created for ${target}.`,
          `Duration: **${duration.label}**`,
          `Expires: ${
            duration.lifetime
              ? "**Never (Lifetime)**"
              : `<t:${Math.floor(expiresAt.getTime() / 1000)}:F>`
          }`,
          `HWID limit: **${formatDevices(maxDevices)}**`,
          `Key: \`${keyString}\``,
          `Role: ${roleResult.reason}`,
          dmSent
            ? "The key was sent via DM."
            : "The member's DMs are closed (or the target is a bot); send the key manually."
        ].join("\n");
        return interaction.editReply(result);
      }
    }

    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "freekey"
    ) {
      if (!isAdmin(interaction)) {
        return interaction.reply({
          content: "You don't have permission to use this command.",
          flags: MessageFlags.Ephemeral
        });
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const target = interaction.options.getUser("user", true);
      const duration = parseDuration(
        interaction.options.getString("duration", true)
      );
      if (!duration) {
        return interaction.editReply(
          "Invalid duration. Use e.g. `6h`, `1d`, `7d`, `30d` or `lifetime`."
        );
      }
      const hwidInput = interaction.options.getInteger("hwid") ?? 1;
      const maxDevices = hwidInput === 0 ? UNLIMITED_DEVICES : hwidInput;

      const { keyString, expiresAt } = await createKeyDoc({
        type: "free",
        duration,
        maxDevices,
        target
      });
      console.log(
        `[${INSTANCE}] Free key created for ${target.username} (${duration.label})`
      );

      let dmSent = !target.bot;
      if (dmSent) {
        try {
          await target.send({
            embeds: [
              buildKeyDmEmbed({
                type: "free",
                keyString,
                duration,
                maxDevices,
                expiresAt
              })
            ]
          });
        } catch {
          dmSent = false;
        }
      }

      return interaction.editReply(
        [
          `Free Key created for ${target}.`,
          `Duration: **${duration.label}**`,
          `Expires: ${expiryText(duration, expiresAt)}`,
          `HWID limit: **${formatDevices(maxDevices)}**`,
          `Key: \`${keyString}\``,
          "Role: not given (free key).",
          dmSent
            ? "The key was sent via DM."
            : "The member's DMs are closed (or the target is a bot); send the key manually."
        ].join("\n")
      );
    }

    // ---- /addkey : tautkan key yang SUDAH ADA ke akun Discord (waktu/tipe/HWID tidak diubah) ----
    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "addkey"
    ) {
      if (!isAdmin(interaction)) {
        return interaction.reply({
          content: "You don't have permission to use this command.",
          flags: MessageFlags.Ephemeral
        });
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const target = interaction.options.getUser("user", true);
      const keyInput = interaction.options.getString("key", true).trim();
      const overwrite = interaction.options.getBoolean("overwrite") ?? false;

      if (target.bot) {
        return interaction.editReply("The target cannot be a bot.");
      }

      const doc = await Key.findOne({ keyString: keyInput });
      if (!doc) return interaction.editReply("Key not found in the database.");
      if (/^PENDING-/i.test(doc.keyString)) {
        return interaction.editReply("That key is not finished generating yet.");
      }

      const newClientId = `discord:${target.id}`;
      const currentOwnerId =
        typeof doc.clientId === "string" && doc.clientId.startsWith("discord:")
          ? doc.clientId.slice(8)
          : null;

      if (doc.clientId === newClientId) {
        return interaction.editReply(`That key is already linked to ${target}.`);
      }
      if (currentOwnerId && !overwrite) {
        return interaction.editReply(
          `That key is already linked to <@${currentOwnerId}>. Use \`overwrite: True\` to move it to ${target}.`
        );
      }

      // Hanya field pemilik yang diubah. Waktu, tipe, dan HWID TIDAK disentuh.
      const updated = await Key.findByIdAndUpdate(
        doc._id,
        { $set: { clientId: newClientId, ownerName: target.username } },
        { new: true }
      );

      const isLifetime = new Date(updated.expiresAt).getFullYear() >= 2099;
      const expUnix = Math.floor(new Date(updated.expiresAt).getTime() / 1000);
      const expired = new Date(updated.expiresAt).getTime() <= Date.now();
      const used = new Set([
        ...(updated.hwids || []),
        ...(updated.hwid ? [updated.hwid] : [])
      ]).size;

      console.log(
        `[${INSTANCE}] Key ${updated.keyString} linked to ${target.username}`
      );

      return interaction.editReply(
        [
          `Key linked to ${target}.`,
          `Key: \`${updated.keyString}\``,
          `Type: **${typeLabel(updated.type)}**`,
          `Expires: ${
            isLifetime
              ? "**Never (Lifetime)**"
              : `<t:${expUnix}:F> (<t:${expUnix}:R>)${expired ? " — **expired**" : ""}`
          }`,
          `HWID: **${used}/${formatDevices(updated.maxDevices ?? 1)}** devices`,
          "Time and HWID were not changed."
        ].join("\n")
      );
    }

    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "giveaway"
    ) {
      if (!isAdmin(interaction)) {
        return interaction.reply({
          content: "You don't have permission to use this command.",
          flags: MessageFlags.Ephemeral
        });
      }
      if (!interaction.inGuild() || !interaction.channel) {
        return interaction.reply({
          content: "Use this command inside a server channel.",
          flags: MessageFlags.Ephemeral
        });
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const keyType = interaction.options.getString("type", true);
      const duration = parseDuration(
        interaction.options.getString("duration", true)
      );
      const endsIn = parseDuration(
        interaction.options.getString("ends_in", true)
      );
      const winnersCount = interaction.options.getInteger("winners") ?? 1;
      const hwidInput = interaction.options.getInteger("hwid") ?? 1;
      const maxDevices = hwidInput === 0 ? UNLIMITED_DEVICES : hwidInput;

      if (!duration) {
        return interaction.editReply(
          "Invalid key duration. Use e.g. `7d`, `30d`, `12h` or `lifetime`."
        );
      }
      if (!endsIn || endsIn.lifetime || endsIn.ms < 60 * 1000) {
        return interaction.editReply(
          "Invalid `ends_in`. Use e.g. `30m`, `1h`, `1d` (minimum 1 minute)."
        );
      }

      const endsAt = new Date(Date.now() + endsIn.ms);
      const endsUnix = Math.floor(endsAt.getTime() / 1000);

      const embed = buildGiveawayEmbed(
        {
          keyType,
          durationInput: duration.plan,
          maxDevices,
          winnersCount,
          endsAt,
          hostId: interaction.user.id
        },
        0
      );
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("giveaway_enter")
          .setLabel("Enter Giveaway")
          .setEmoji("🎉")
          .setStyle(ButtonStyle.Success)
      );

      const msg = await interaction.channel.send({
        embeds: [embed],
        components: [row]
      });

      await Giveaway.create({
        guildId: interaction.guildId,
        channelId: interaction.channelId,
        messageId: msg.id,
        hostId: interaction.user.id,
        keyType,
        durationInput: duration.plan,
        maxDevices,
        winnersCount,
        endsAt
      });

      return interaction.editReply(
        `Giveaway started! It ends <t:${endsUnix}:R>. Winners get their key via DM automatically (no role is given).`
      );
    }

    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "editkey"
    ) {
      if (!isAdmin(interaction)) {
        return interaction.reply({
          content: "You don't have permission to use this command.",
          flags: MessageFlags.Ephemeral
        });
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const keyInput = interaction.options.getString("key", true).trim();
      const durationInput = interaction.options.getString("duration");
      const addInput = interaction.options.getString("add_time");
      const hwidInput = interaction.options.getInteger("hwid");
      const resetDevices = interaction.options.getBoolean("reset_devices") ?? false;
      const newName = (interaction.options.getString("new_name") || "").trim();

      const doc = await Key.findOne({ keyString: keyInput });
      if (!doc) return interaction.editReply("Key not found.");

      if (durationInput && addInput) {
        return interaction.editReply(
          "Use either `duration` (set) or `add_time` (extend), not both."
        );
      }

      const set = {};
      const inc = {};
      const changes = [];
      const isLifetimeNow = new Date(doc.expiresAt).getFullYear() >= 2099;

      // ---- time ----
      if (durationInput) {
        const d = parseDuration(durationInput);
        if (!d) {
          return interaction.editReply(
            "Invalid `duration`. Use e.g. `7d`, `30d`, `12h` or `lifetime`."
          );
        }
        set.plan = d.plan;
        if (d.lifetime) {
          set.expiresAt = LIFETIME_DATE;
          set.durationHours = 0;
          changes.push("Time: **Lifetime**");
        } else {
          set.expiresAt = new Date(Date.now() + d.ms);
          set.durationHours = Math.max(1, Math.round(d.ms / (60 * 60 * 1000)));
          changes.push(
            `Time: set to **${d.label}** from now (expires <t:${Math.floor(
              set.expiresAt.getTime() / 1000
            )}:F>)`
          );
        }
      }
      if (addInput) {
        const d = parseDuration(addInput);
        if (!d || d.lifetime) {
          return interaction.editReply(
            "Invalid `add_time`. Use e.g. `7d`, `12h` or `1mo`."
          );
        }
        if (isLifetimeNow) {
          return interaction.editReply(
            "This key is already Lifetime. Use `duration` to change it."
          );
        }
        // extend from the current expiry (or from now if it already expired)
        const base = Math.max(new Date(doc.expiresAt).getTime(), Date.now());
        const newExp = new Date(base + d.ms);
        if (newExp.getTime() >= LIFETIME_DATE.getTime()) {
          set.expiresAt = LIFETIME_DATE;
          set.durationHours = 0;
          changes.push("Time: **Lifetime**");
        } else {
          set.expiresAt = newExp;
          set.durationHours =
            (doc.durationHours || 0) + Math.round(d.ms / (60 * 60 * 1000));
          changes.push(
            `Time: added **${d.label}** (expires <t:${Math.floor(
              newExp.getTime() / 1000
            )}:F>)`
          );
        }
      }

      // ---- HWID ----
      if (hwidInput !== null) {
        set.maxDevices = hwidInput;
        changes.push(`HWID limit: **${formatDevices(hwidInput)}**`);
      }
      if (resetDevices) {
        set.hwid = null;
        set.hwids = [];
        set.hwidSeen = [];
        set.hwidSwaps = [];
        set.hwidResetAt = new Date();
        inc.hwidResetCount = 1;
        changes.push("Devices: **reset** (all linked devices cleared)");
      }

      // ---- rename ----
      if (newName) {
        if (!/^[A-Za-z0-9_-]{4,64}$/.test(newName)) {
          return interaction.editReply(
            "Invalid name. Use 4–64 characters: letters, numbers, `-` and `_` only."
          );
        }
        if (/^PENDING-/i.test(newName)) {
          return interaction.editReply("Key name cannot start with `PENDING-`.");
        }
        if (newName !== doc.keyString) {
          const taken = await Key.exists({ keyString: newName });
          if (taken) {
            return interaction.editReply("That key name is already in use.");
          }
          set.keyString = newName;
          changes.push(`Name: \`${doc.keyString}\` → \`${newName}\``);
        }
      }

      let current = doc;
      if (changes.length) {
        const update = { $set: set };
        if (Object.keys(inc).length) update.$inc = inc;
        try {
          current = await Key.findByIdAndUpdate(doc._id, update, { new: true });
        } catch (err) {
          if (err && err.code === 11000) {
            return interaction.editReply("That key name is already in use.");
          }
          throw err;
        }
      }

      const used = new Set([
        ...(current.hwids || []),
        ...(current.hwid ? [current.hwid] : [])
      ]).size;
      const expUnix = Math.floor(new Date(current.expiresAt).getTime() / 1000);
      const expired = new Date(current.expiresAt).getTime() <= Date.now();

      const info = [
        `Key: \`${current.keyString}\``,
        `Type: **${current.type}**${current.plan ? ` (${current.plan})` : ""}`,
        `Owner: ${
          current.clientId && current.clientId.startsWith("discord:")
            ? `<@${current.clientId.slice(8)}>`
            : current.ownerName || "—"
        }`,
        `Expires: ${
          new Date(current.expiresAt).getFullYear() >= 2099
            ? "**Never (Lifetime)**"
            : `<t:${expUnix}:F> (<t:${expUnix}:R>)${expired ? " — **expired**" : ""}`
        }`,
        `HWID: **${used}/${formatDevices(current.maxDevices ?? 1)}** devices`
      ];

      return interaction.editReply(
        changes.length
          ? ["**Key updated.**", ...changes.map((c) => `• ${c}`), "", ...info].join("\n")
          : [
              "**Key info** (no changes — add `duration`, `add_time`, `hwid`, `reset_devices` or `new_name` to edit)",
              "",
              ...info
            ].join("\n")
      );
    }

    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "infoprem"
    ) {
      if (!isAdmin(interaction)) {
        return interaction.reply({
          content: "You don't have permission to use this command.",
          flags: MessageFlags.Ephemeral
        });
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const includeExpired = interaction.options.getBoolean("expired") ?? false;
      const filter = { type: "premium" };
      if (!includeExpired) filter.expiresAt = { $gt: new Date() };
      const docs = await Key.find(filter).sort({ createdAt: -1 }).lean();

      if (!docs.length) {
        return interaction.editReply(
          includeExpired ? "No Premium keys found." : "No active Premium keys found."
        );
      }

      const blocks = docs.map((k, i) => {
        const discordId =
          typeof k.clientId === "string" && k.clientId.startsWith("discord:")
            ? k.clientId.slice(8)
            : null;
        const owner = `${k.ownerName || "Unknown"}${discordId ? ` (<@${discordId}>)` : ""}`;
        const exp = k.expiresAt ? new Date(k.expiresAt) : null;
        const isLifetime = exp && exp.getFullYear() >= 2099;
        const expired = exp && exp.getTime() <= Date.now();
        const durationLabel = isLifetime
          ? "Lifetime"
          : k.plan || (k.durationHours ? `${k.durationHours}h` : "-");
        const expText = isLifetime
          ? "Never"
          : exp
          ? `<t:${Math.floor(exp.getTime() / 1000)}:R>`
          : "Unknown";
        const hwids = [
          ...new Set([...(k.hwids || []), ...(k.hwid ? [k.hwid] : [])])
        ];
        const shown = hwids.slice(0, 5).map((h) => `\`${h}\``);
        if (hwids.length > 5) shown.push(`+${hwids.length - 5} more`);
        const hwidText = shown.length ? shown.join("\n") : "`(not linked yet)`";
        return [
          `**${i + 1}. ${owner}**${expired ? " 🔴 Expired" : ""}`,
          `Key: \`${k.keyString}\``,
          `Duration: ${durationLabel} • Expires: ${expText}`,
          `HWID (${hwids.length}/${formatDevices(k.maxDevices ?? 1)}):\n${hwidText}`
        ].join("\n");
      });

      // One embed per message (Discord caps total embed text at 6000 per message)
      const pages = [];
      let cur = "";
      for (const b of blocks) {
        const next = cur ? `${cur}\n\n${b}` : b;
        if (next.length > 3500) {
          pages.push(cur);
          cur = b;
        } else {
          cur = next;
        }
      }
      if (cur) pages.push(cur);

      const limited = pages.slice(0, 20);
      for (let i = 0; i < limited.length; i++) {
        const embed = new EmbedBuilder()
          .setColor(0x22c55e)
          .setTitle(
            i === 0
              ? `BOKHUB Premium Keys (${docs.length})`
              : `Premium Keys — page ${i + 1}/${limited.length}`
          )
          .setDescription(limited[i])
          .setFooter({ text: "Admin only • Do not share these keys." });
        if (i === 0) await interaction.editReply({ embeds: [embed] });
        else
          await interaction.followUp({
            embeds: [embed],
            flags: MessageFlags.Ephemeral
          });
      }
      return;
    }

    if (interaction.isButton()) {
      if (interaction.customId === "giveaway_enter") {
        const g = await Giveaway.findOne({ messageId: interaction.message.id });
        if (!g) {
          return interaction.reply({
            content: "Giveaway not found.",
            flags: MessageFlags.Ephemeral
          });
        }
        if (g.ended || g.endsAt.getTime() <= Date.now()) {
          return interaction.reply({
            content: "This giveaway has ended.",
            flags: MessageFlags.Ephemeral
          });
        }
        const updated = await Giveaway.findOneAndUpdate(
          {
            _id: g._id,
            ended: false,
            entrants: { $ne: interaction.user.id }
          },
          { $addToSet: { entrants: interaction.user.id } },
          { new: true }
        );
        if (!updated) {
          return interaction.reply({
            content: "You're already entered. Good luck!",
            flags: MessageFlags.Ephemeral
          });
        }
        scheduleEntryUpdate(g.messageId);
        return interaction.reply({
          content: `You're in! Good luck 🍀 (${updated.entrants.length} entries so far)`,
          flags: MessageFlags.Ephemeral
        });
      }

      if (interaction.customId === "panel_price") {
        return interaction.reply({
          embeds: [buildPriceEmbed()],
          flags: MessageFlags.Ephemeral
        });
      }

      // ---- Panel: Payment button ----
      if (interaction.customId === "panel_payment") {
        return interaction.reply({
          embeds: [buildPaymentEmbed()],
          flags: MessageFlags.Ephemeral
        });
      }

      if (interaction.customId === "panel_script") {
        const embed = new EmbedBuilder()
          .setColor(0x8b5cf6)
          .setTitle("BOKHUB | Script Loader")
          .addFields({ name: "Loader", value: `\`\`\`lua\n${LOADER}\n\`\`\`` });
        return interaction.reply({
          embeds: [embed],
          flags: MessageFlags.Ephemeral
        });
      }

      if (interaction.customId === "panel_role") {
        if (!interaction.inGuild() || !PREMIUM_ROLE_ID) {
          return interaction.reply({
            content: "The Premium role is not configured in the bot.",
            flags: MessageFlags.Ephemeral
          });
        }
        const activeKey = await Key.findOne({
          clientId: `discord:${interaction.user.id}`,
          type: "premium",
          expiresAt: { $gt: new Date() }
        });
        if (!activeKey) {
          return interaction.reply({
            content:
              "You don't have an active Premium Key linked to this Discord account.",
            flags: MessageFlags.Ephemeral
          });
        }
        const roleResult = await grantPremiumRole(
          interaction.guild,
          interaction.user.id,
          PREMIUM_ROLE_ID,
          interaction.member
        );
        return interaction.reply({
          content: roleResult.reason,
          flags: MessageFlags.Ephemeral
        });
      }

      if (interaction.customId === "panel_reset") {
        return interaction.reply({
          content: `**BOKHUB HWID Reset**\nOpen this page: ${RESET_URL}`,
          flags: MessageFlags.Ephemeral
        });
      }

      if (interaction.customId === "panel_stats") {
        const keys = await Key.find({
          clientId: `discord:${interaction.user.id}`
        });
        if (!keys.length) {
          return interaction.reply({
            content: "No keys are linked to your Discord account.",
            flags: MessageFlags.Ephemeral
          });
        }
        const lines = keys.map((k) => {
          const expText =
            k.expiresAt && new Date(k.expiresAt).getFullYear() >= 2099
              ? "Lifetime"
              : k.expiresAt
              ? `<t:${Math.floor(new Date(k.expiresAt).getTime() / 1000)}:R>`
              : "Unknown";
          const usedDevices = new Set([
            ...(k.hwids || []),
            ...(k.hwid ? [k.hwid] : [])
          ]).size;
          return `• \`${k.keyString}\` (${k.type}) — Exp: ${expText} — HWID: ${usedDevices}/${formatDevices(
            k.maxDevices ?? 1
          )}`;
        });
        return interaction.reply({
          content: `**Your Key Stats**\n${lines.join("\n")}`,
          flags: MessageFlags.Ephemeral
        });
      }
    }
  } catch (error) {
    // 10062 = Unknown interaction, 40060 = already acknowledged.
    // Usually a second bot instance with the same token answered first,
    // or this instance replied later than Discord's 3 second limit.
    if (error?.code === 10062 || error?.code === 40060) {
      console.warn(
        `[${INSTANCE}] Interaction ${interaction.commandName || interaction.customId} failed (code ${error.code}). ` +
          "Check that only ONE bot instance is running with this token."
      );
      return;
    }
    console.error(`[${INSTANCE}] Interaction error:`, error);
    const message = `Something went wrong (${error?.code || error?.name || "unknown"}). Check the bot logs and database connection.`;
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(message).catch(() => {});
    } else {
      await interaction
        .reply({ content: message, flags: MessageFlags.Ephemeral })
        .catch(() => {});
    }
  }
});

// ---- /value : autocomplete dropdown + command ----
client.on("interactionCreate", async (interaction) => {
  // Autocomplete (live search while typing)
  if (interaction.isAutocomplete()) {
    if (interaction.commandName !== "value") return;
    try {
      const focused = interaction.options.getFocused();

      // If the cache is empty (e.g. failed at startup), try to reload for max 2 seconds
      if (!valuesCache.items.length) {
        await Promise.race([
          loadValues(),
          new Promise((resolve) => setTimeout(resolve, 2000))
        ]);
      }

      let choices;
      if (!valuesCache.items.length) {
        choices = [
          {
            name: "Data belum termuat, coba lagi sebentar…",
            value: NOT_LOADED_VALUE
          }
        ];
      } else {
        const results = searchValues(focused, 25);
        choices = results.length
          ? results.map((it) => ({
              name: `${it.name} (${it.category})`.slice(0, 100),
              value: String(it.id).slice(0, 100)
            }))
          : [
              {
                name: `Item "${focused}" tidak ditemukan`.slice(0, 100),
                value: NOT_FOUND_VALUE
              }
            ];
      }
      await interaction.respond(choices);
    } catch (err) {
      if (err?.code !== 10062 && err?.code !== 40060) {
        console.error(`[${INSTANCE}] Autocomplete error:`, err);
      }
    }
    return;
  }

  // /value command
  if (!interaction.isChatInputCommand() || interaction.commandName !== "value") {
    return;
  }
  try {
    const input = interaction.options.getString("item", true).trim();

    if (input === NOT_FOUND_VALUE || input === NOT_LOADED_VALUE) {
      return interaction.reply({
        content:
          input === NOT_FOUND_VALUE
            ? "Item tidak ditemukan. Ketik nama item lalu pilih dari daftar autocomplete."
            : "Data item belum termuat. Coba lagi sebentar.",
        flags: MessageFlags.Ephemeral
      });
    }

    await interaction.deferReply();
    if (!valuesCache.items.length) await loadValues();

    // Picked from the dropdown -> id. If typed manually, match by name / best search result.
    const item =
      valuesCache.byId.get(input) ||
      valuesCache.items.find((i) => i._name === input.toLowerCase()) ||
      searchValues(input, 1)[0];

    if (!item) {
      return interaction.editReply(`Item **${input}** tidak ditemukan.`);
    }
    return interaction.editReply({ embeds: [buildValueEmbed(item)] });
  } catch (err) {
    if (err?.code === 10062 || err?.code === 40060) return;
    console.error(`[${INSTANCE}] /value error:`, err);
    const msg = "Terjadi kesalahan saat mengambil data item.";
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(msg).catch(() => {});
    } else {
      await interaction
        .reply({ content: msg, flags: MessageFlags.Ephemeral })
        .catch(() => {});
    }
  }
});

async function endGiveaway(g) {
  // Claim atomically so a giveaway can never end twice
  const claimed = await Giveaway.findOneAndUpdate(
    { _id: g._id, ended: false },
    { ended: true },
    { new: true }
  );
  if (!claimed) return;

  try {
    const duration = parseDuration(claimed.durationInput);
    const channel = await client.channels
      .fetch(claimed.channelId)
      .catch(() => null);
    const message = channel
      ? await channel.messages.fetch(claimed.messageId).catch(() => null)
      : null;

    // Pick random winners
    const pool = [...claimed.entrants];
    const winnerIds = [];
    while (pool.length && winnerIds.length < claimed.winnersCount) {
      winnerIds.push(pool.splice(crypto.randomInt(pool.length), 1)[0]);
    }

    const delivered = [];
    const dmFailed = [];
    for (const id of winnerIds) {
      const user = await client.users.fetch(id).catch(() => null);
      if (!user || !duration) continue;
      const { keyString, expiresAt } = await createKeyDoc({
        type: claimed.keyType,
        duration,
        maxDevices: claimed.maxDevices,
        target: user
      });

      // Giveaway TIDAK memberikan role Premium — pemenang hanya dapat key via DM.
      // Role hanya diberikan lewat /keyprem atau tombol "Get Role" di panel.

      try {
        await user.send({
          embeds: [
            buildKeyDmEmbed({
              type: claimed.keyType,
              keyString,
              duration,
              maxDevices: claimed.maxDevices,
              expiresAt
            })
          ]
        });
        delivered.push(id);
      } catch {
        dmFailed.push({ id, keyString });
      }
    }

    const winnerMentions = winnerIds.map((id) => `<@${id}>`).join(", ");
    const prizeText = `${typeLabel(claimed.keyType)} Key — ${
      duration ? duration.label : claimed.durationInput
    }`;

    if (message) {
      const endedEmbed = new EmbedBuilder()
        .setColor(0x6b7280)
        .setTitle("🎉 BOKHUB Giveaway — Ended")
        .setDescription(
          [
            `**Prize:** ${prizeText}`,
            `**Entries:** ${claimed.entrants.length}`,
            `**Winners:** ${winnerMentions || "No valid entries"}`,
            `**Hosted by:** <@${claimed.hostId}>`
          ].join("\n")
        )
        .setFooter({ text: "BOKHUB · Giveaway" });

      const disabledRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("giveaway_enter")
          .setLabel("Giveaway Ended")
          .setEmoji("🎉")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(true)
      );

      await message
        .edit({ embeds: [endedEmbed], components: [disabledRow] })
        .catch(() => {});
    }

    if (channel) {
      await channel
        .send(
          winnerIds.length
            ? `🎉 Congratulations ${winnerMentions}! You won a **${prizeText}**. Check your DMs — if they're closed, press **Get Stats** on the panel to see your key.`
            : "🎉 The giveaway ended but nobody entered."
        )
        .catch(() => {});
    }

    // Tell the host about winners whose DMs were closed
    if (dmFailed.length) {
      const host = await client.users.fetch(claimed.hostId).catch(() => null);
      if (host) {
        await host
          .send(
            [
              "These giveaway winners have closed DMs. Send them their key manually:",
              ...dmFailed.map((x) => `<@${x.id}> — \`${x.keyString}\``)
            ].join("\n")
          )
          .catch(() => {});
      }
    }
  } catch (err) {
    console.error("End giveaway error:", err);
  }
}

async function checkGiveaways() {
  try {
    const due = await Giveaway.find({
      ended: false,
      endsAt: { $lte: new Date() }
    });
    for (const g of due) await endGiveaway(g);
  } catch (err) {
    console.error("Giveaway check error:", err);
  }
}

async function start() {
  if (!TOKEN || !CLIENT_ID || !MONGODB_URI) {
    throw new Error(
      "DISCORD_TOKEN, DISCORD_CLIENT_ID, and MONGODB_URI are required in .env"
    );
  }
  await mongoose.connect(MONGODB_URI);
  console.log("MongoDB connected.");
  await registerCommands();
  await loadValues(); // never throws; if it fails it is retried automatically
  await client.login(TOKEN);
}

start().catch((error) => {
  console.error("Bot failed to start:", error);
  process.exit(1);
});