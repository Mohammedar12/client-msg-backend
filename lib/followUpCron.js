const cron = require("node-cron");
const { supabase } = require("./supabase");
const { renderTemplate } = require("./render");
const { sendEmail } = require("./resend");
const { hasRepliedSince, maybeScheduleRepeat } = require("./repeat");

async function alreadyQueued(followUpId) {
  const { data } = await supabase
    .from("whatsapp_send_queue")
    .select("id")
    .eq("follow_up_id", followUpId)
    .in("status", ["queued", "sending"])
    .maybeSingle();
  return Boolean(data);
}

async function cancelIfReplied(followUp) {
  if (!followUp.reply_check_since) return false;
  const replied = await hasRepliedSince(
    followUp.client_id,
    followUp.reply_check_since,
  );
  if (replied) {
    await supabase
      .from("follow_ups")
      .update({ status: "cancelled" })
      .eq("id", followUp.id);
    console.log(
      `[cron] Cancelled follow-up ${followUp.id} — client already replied.`,
    );
  }
  return replied;
}

const FOLLOW_UP_SELECT =
  "id, client_id, template_id, channel, repeat_if_no_reply_days, repeat_count, max_repeats, reply_check_since, clients(id, name, phone, email), templates(id, body, subject)";

async function processDueWhatsappFollowUps() {
  const { data: dueFollowUps, error } = await supabase
    .from("follow_ups")
    .select(FOLLOW_UP_SELECT)
    .eq("status", "pending")
    .eq("channel", "whatsapp")
    .lte("due_at", new Date().toISOString());

  if (error) {
    console.error(
      "[cron] Failed to fetch due WhatsApp follow-ups:",
      error.message,
    );
    return;
  }

  for (const followUp of dueFollowUps || []) {
    const client = followUp.clients;
    const template = followUp.templates;

    if (!client || !template) {
      console.warn(
        `[cron] Skipping follow-up ${followUp.id} — missing client or template.`,
      );
      continue;
    }

    if (await cancelIfReplied(followUp)) continue;
    if (await alreadyQueued(followUp.id)) continue;

    const body = renderTemplate(template.body, client);

    const { error: insertError } = await supabase
      .from("whatsapp_send_queue")
      .insert({
        client_id: client.id,
        phone: client.phone,
        body,
        follow_up_id: followUp.id,
        status: "queued",
      });

    if (insertError) {
      console.error(
        `[cron] Failed to queue follow-up ${followUp.id}:`,
        insertError.message,
      );
    } else {
      console.log(`[cron] Queued follow-up ${followUp.id} for ${client.name}`);
    }
  }
}

async function processDueEmailFollowUps() {
  const { data: dueFollowUps, error } = await supabase
    .from("follow_ups")
    .select(FOLLOW_UP_SELECT)
    .eq("status", "pending")
    .eq("channel", "email")
    .lte("due_at", new Date().toISOString());

  if (error) {
    console.error(
      "[cron] Failed to fetch due email follow-ups:",
      error.message,
    );
    return;
  }

  for (const followUp of dueFollowUps || []) {
    const client = followUp.clients;
    const template = followUp.templates;

    if (!client || !template) {
      console.warn(
        `[cron] Skipping follow-up ${followUp.id} — missing client or template.`,
      );
      continue;
    }
    if (await cancelIfReplied(followUp)) continue;

    if (!client.email) {
      console.warn(
        `[cron] Skipping follow-up ${followUp.id} — client ${client.name} has no email on file.`,
      );
      await supabase
        .from("follow_ups")
        .update({ status: "failed" })
        .eq("id", followUp.id);
      continue;
    }

    const body = renderTemplate(template.body, client);
    const subject = renderTemplate(template.subject || "", client);
    const sentAt = new Date().toISOString();

    try {
      await sendEmail(client.email, subject, body);

      await supabase
        .from("follow_ups")
        .update({ status: "sent", sent_at: sentAt })
        .eq("id", followUp.id);
      await supabase.from("messages").insert({
        client_id: client.id,
        channel: "email",
        direction: "outbound",
        body,
        status: "sent",
      });

      console.log(
        `[cron] Sent email follow-up ${followUp.id} to ${client.email}`,
      );
      await maybeScheduleRepeat(followUp, sentAt);
    } catch (err) {
      console.error(
        `[cron] Failed to send email follow-up ${followUp.id}:`,
        err.message,
      );
      await supabase
        .from("follow_ups")
        .update({ status: "failed" })
        .eq("id", followUp.id);
    }

    // Small courtesy delay between batch emails — not pacing-critical like
    // WhatsApp, but avoids hammering Resend in a tight loop.
    await new Promise((r) => setTimeout(r, 2000));
  }
}

function startFollowUpCron() {
  // Every 3 minutes — frequent enough that "due now" feels responsive,
  // without hammering Supabase.
  cron.schedule("*/3 * * * *", async () => {
    await processDueWhatsappFollowUps();
    await processDueEmailFollowUps();
  });
  console.log(
    "[cron] Follow-up watcher started (every 3 minutes, WhatsApp + email).",
  );
}

module.exports = {
  startFollowUpCron,
  processDueWhatsappFollowUps,
  processDueEmailFollowUps,
};
