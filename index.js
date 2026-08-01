require("dotenv").config();

const express = require("express");
const { supabase } = require("./lib/supabase");
const { client, state, attachInboundLogger } = require("./lib/whatsappClient");
const { startQueueWorker } = require("./lib/queueWorker");
const { startFollowUpCron } = require("./lib/followUpCron");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3001;
const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY;

if (!INTERNAL_API_KEY) {
  console.warn(
    "[server] INTERNAL_API_KEY is not set — this service's status/qr/send endpoints are unprotected on the LAN. Set it in whatsapp-service/.env.",
  );
}

app.use((req, res, next) => {
  if (!INTERNAL_API_KEY) return next(); // unconfigured — see warning above
  if (req.headers["x-internal-key"] !== INTERNAL_API_KEY) {
    return res.status(401).json({ error: "unauthorized" });
  }
  next();
});

// GET /status — connection state for the admin page to poll.
app.get("/status", (_req, res) => {
  res.json({ state: state.status });
});

// GET /qr — current pairing QR code as a data URL, if one is pending.
app.get("/qr", (_req, res) => {
  res.json({ qr: state.qrDataUrl });
});

// POST /send — queue a message. { client_id, phone, body }
// Kept for architectural parity with the build spec; the Next.js app
// currently writes to whatsapp_send_queue directly since it already
// holds a Supabase connection, but this endpoint works the same way
// for anything else that wants to queue a send over the LAN.
app.post("/send", async (req, res) => {
  const { client_id, phone, body } = req.body || {};
  if (!phone || !body) {
    return res.status(400).json({ error: "phone and body are required" });
  }
  const { error } = await supabase
    .from("whatsapp_send_queue")
    .insert({ client_id: client_id ?? null, phone, body, status: "queued" });

  if (error) return res.status(500).json({ error: error.message });
  res.json({ queued: true });
});

app.listen(PORT, () => {
  console.log(
    `[server] whatsapp-service listening on port ${PORT} (LAN only, do not expose publicly)`,
  );
});

attachInboundLogger(supabase);
startQueueWorker();
startFollowUpCron();
client.initialize();
