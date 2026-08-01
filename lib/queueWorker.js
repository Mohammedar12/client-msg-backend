const { supabase } = require("./supabase");
const { getSettings } = require("../config");
const { state: connectionState, sendWithTyping } = require("./whatsappClient");
const { maybeScheduleRepeat } = require("./repeat");
const { sendEmail } = require("./resend");

let sendsSinceLastBreak = 0;
let nextBreakThreshold = null;

const ALERT_EMAIL = process.env.ALERT_EMAIL;
const FAILURE_ALERT_THRESHOLD = 5;
let consecutiveFailures = 0;
let failureAlertSent = false;

function randomBetween(min, max) {
  return Math.floor(Math.random() * (max - min)) + min;
}

function withinActiveHours(settings) {
  const hour = new Date().getHours();
  return (
    hour >= settings.active_hours_start && hour < settings.active_hours_end
  );
}

async function sentToday() {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const { count, error } = await supabase
    .from("whatsapp_send_queue")
    .select("id", { count: "exact", head: true })
    .eq("status", "sent")
    .gte("scheduled_for", startOfDay.toISOString());
  if (error) {
    console.error("[queue] Failed to count today's sends:", error.message);
    return 0;
  }
  return count ?? 0;
}

async function nextQueuedItem() {
  const { data, error } = await supabase
    .from("whatsapp_send_queue")
    .select("*")
    .eq("status", "queued")
    .lte("scheduled_for", new Date().toISOString())
    .order("scheduled_for", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("[queue] Failed to fetch next item:", error.message);
    return null;
  }
  return data;
}

async function markFollowUpSent(followUpId) {
  if (!followUpId) return;
  const sentAt = new Date().toISOString();

  const { data: followUp } = await supabase
    .from("follow_ups")
    .select(
      "id, client_id, template_id, channel, repeat_if_no_reply_days, repeat_count, max_repeats",
    )
    .eq("id", followUpId)
    .single();

  await supabase
    .from("follow_ups")
    .update({ status: "sent", sent_at: sentAt })
    .eq("id", followUpId);

  if (followUp) {
    await maybeScheduleRepeat(followUp, sentAt);
  }
}

async function markFollowUpFailed(followUpId) {
  if (!followUpId) return;
  await supabase
    .from("follow_ups")
    .update({ status: "failed", sent_at: null })
    .eq("id", followUpId);
}

async function processOne(item, settings) {
  await supabase
    .from("whatsapp_send_queue")
    .update({ status: "sending" })
    .eq("id", item.id);

  try {
    await sendWithTyping(item.phone, item.body);

    await supabase
      .from("whatsapp_send_queue")
      .update({ status: "sent" })
      .eq("id", item.id);
    await supabase.from("messages").insert({
      client_id: item.client_id,
      channel: "whatsapp",
      direction: "outbound",
      body: item.body,
      status: "sent",
    });
    await markFollowUpSent(item.follow_up_id);
    console.log(`[queue] Sent to ${item.phone}`);

    consecutiveFailures = 0;
    failureAlertSent = false;
  } catch (err) {
    console.error(`[queue] Send failed for ${item.phone}:`, err.message);
    await supabase
      .from("whatsapp_send_queue")
      .update({ status: "failed" })
      .eq("id", item.id);
    await markFollowUpFailed(item.follow_up_id);

    consecutiveFailures += 1;
    if (
      consecutiveFailures >= FAILURE_ALERT_THRESHOLD &&
      !failureAlertSent &&
      ALERT_EMAIL
    ) {
      failureAlertSent = true; // one alert per streak, not one per failure
      try {
        await sendEmail(
          ALERT_EMAIL,
          "ClientOps: repeated WhatsApp send failures",
          `The last ${consecutiveFailures} WhatsApp sends in a row have failed, even though the connection shows as connected. This can mean the number's been temporarily restricted — worth checking WhatsApp on the phone directly before sending more.`,
        );
      } catch (alertErr) {
        console.error(
          "[queue] Failed to send failure-streak alert email:",
          alertErr.message,
        );
      }
    }
  }

  sendsSinceLastBreak += 1;
  if (nextBreakThreshold === null) {
    nextBreakThreshold = randomBetween(
      settings.long_break_every_min,
      settings.long_break_every_max,
    );
  }

  if (sendsSinceLastBreak >= nextBreakThreshold) {
    const breakMs = randomBetween(
      settings.long_break_min_ms,
      settings.long_break_max_ms,
    );
    console.log(
      `[queue] Taking a longer break: ${Math.round(breakMs / 60000)} min`,
    );
    sendsSinceLastBreak = 0;
    nextBreakThreshold = null;
    return breakMs;
  }

  return randomBetween(settings.min_delay_ms, settings.max_delay_ms);
}

async function tick() {
  const settings = await getSettings();

  if (connectionState.status !== "connected") {
    return 10_000; // not paired yet, check back soon
  }

  if (!withinActiveHours(settings)) {
    return 60_000; // outside active hours, check again in a minute
  }

  const sent = await sentToday();
  if (sent >= settings.daily_cap) {
    return 5 * 60_000; // cap hit, check again in a few minutes in case it's near midnight
  }

  const item = await nextQueuedItem();
  if (!item) {
    return 5_000; // nothing to do, poll again soon
  }

  return processOne(item, settings);
}

function startQueueWorker() {
  console.log("[queue] Worker started.");
  const loop = async () => {
    let waitMs = 5_000;
    try {
      waitMs = await tick();
    } catch (err) {
      console.error("[queue] Unexpected error, backing off:", err.message);
      waitMs = 15_000;
    }
    setTimeout(loop, waitMs);
  };
  loop();
}

module.exports = { startQueueWorker };
