const { Client, LocalAuth } = require("whatsapp-web.js");
const qrcode = require("qrcode");
const { sendEmail } = require("./resend");

const SESSION_DIR = process.env.WWEBJS_SESSION_DIR || "./.wwebjs_auth";
const ALERT_EMAIL = process.env.ALERT_EMAIL;

// In-memory connection state exposed to the Next.js admin page via /status and /qr.
const state = {
  status: "disconnected", // 'qr_pending' | 'connected' | 'disconnected'
  qrDataUrl: null,
};

async function sendAlert(subject, body) {
  if (!ALERT_EMAIL) {
    console.warn(
      "[whatsapp] ALERT_EMAIL not set — skipping email alert:",
      subject,
    );
    return;
  }
  try {
    await sendEmail(ALERT_EMAIL, subject, body);
  } catch (err) {
    console.error("[whatsapp] Failed to send alert email:", err.message);
  }
}

const client = new Client({
  authStrategy: new LocalAuth({ dataPath: SESSION_DIR }),
  puppeteer: {
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  },
});

client.on("qr", async (qr) => {
  state.status = "qr_pending";
  state.qrDataUrl = await qrcode.toDataURL(qr);
  console.log(
    "[whatsapp] Scan the QR code from the admin page (/admin/whatsapp) to pair.",
  );
});

client.on("ready", () => {
  const wasDisconnected = state.status === "disconnected";
  state.status = "connected";
  state.qrDataUrl = null;
  console.log("[whatsapp] Connected.");

  // Only alert on an actual reconnect after a disconnect, not on the very
  // first pairing — that one's obvious since you're watching the QR page.
  if (wasDisconnected) {
    sendAlert(
      "ClientOps: WhatsApp reconnected",
      `The WhatsApp connection came back at ${new Date().toLocaleString()}. Anything queued while it was down will resume sending.`,
    );
  }
});

client.on("disconnected", (reason) => {
  state.status = "disconnected";
  console.warn("[whatsapp] Disconnected:", reason);
  sendAlert(
    "ClientOps: WhatsApp disconnected",
    `The WhatsApp connection dropped at ${new Date().toLocaleString()} (reason: ${reason}). Messages will queue up but won't send until it's reconnected — check /admin/whatsapp.`,
  );
});

// Incoming messages get logged to Supabase so the message history stays complete
// even for replies that never came through a follow-up or manual send.
function attachInboundLogger(supabase) {
  client.on("message", async (msg) => {
    if (msg.fromMe) return;
    try {
      const phone = msg.from.replace(/@c\.us$/, "");
      const { data: matchedClient } = await supabase
        .from("clients")
        .select("id")
        .eq("phone", phone)
        .maybeSingle();

      await supabase.from("messages").insert({
        client_id: matchedClient?.id ?? null,
        channel: "whatsapp",
        direction: "inbound",
        body: msg.body,
        status: "delivered",
      });
    } catch (err) {
      console.error("[whatsapp] Failed to log inbound message:", err.message);
    }
  });
}

async function sendWithTyping(phone, body) {
  const chatId = phone.includes("@c.us")
    ? phone
    : `${phone.replace(/\D/g, "")}@c.us`;
  const chat = await client.getChatById(chatId).catch(() => null);

  if (chat) {
    await chat.sendStateTyping();
    const typingMs = Math.min(4000, Math.max(1500, body.length * 40));
    await new Promise((r) => setTimeout(r, typingMs));
  }

  return client.sendMessage(chatId, body);
}

module.exports = { client, state, sendWithTyping, attachInboundLogger };
