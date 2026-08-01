const { supabase } = require("./supabase");

// True if the client has sent an inbound message since `since`.
async function hasRepliedSince(clientId, since) {
  if (!since) return false;
  const { data } = await supabase
    .from("messages")
    .select("id")
    .eq("client_id", clientId)
    .eq("direction", "inbound")
    .gt("created_at", since)
    .limit(1)
    .maybeSingle();
  return Boolean(data);
}

// After a follow-up successfully sends, chain the next "no reply yet?"
// check if the rule allows another repeat. `sentAt` becomes the new
// "waiting since" marker the next repeat will check against.
async function maybeScheduleRepeat(followUp, sentAt) {
  if (!followUp.repeat_if_no_reply_days) return;
  if (followUp.repeat_count >= followUp.max_repeats) return;

  const dueAt = new Date(
    new Date(sentAt).getTime() +
      followUp.repeat_if_no_reply_days * 24 * 60 * 60 * 1000,
  );

  const { error } = await supabase.from("follow_ups").insert({
    client_id: followUp.client_id,
    template_id: followUp.template_id,
    channel: followUp.channel,
    due_at: dueAt.toISOString(),
    status: "pending",
    repeat_if_no_reply_days: followUp.repeat_if_no_reply_days,
    max_repeats: followUp.max_repeats,
    repeat_count: followUp.repeat_count + 1,
    reply_check_since: sentAt,
  });

  if (error) {
    console.error(
      `[repeat] Failed to schedule repeat for follow-up ${followUp.id}:`,
      error.message,
    );
  } else {
    console.log(
      `[repeat] Scheduled repeat #${followUp.repeat_count + 1}/${followUp.max_repeats} for client ${followUp.client_id}, due ${dueAt.toISOString()}`,
    );
  }
}

module.exports = { hasRepliedSince, maybeScheduleRepeat };
