const { supabase } = require("./lib/supabase");

// Fallback defaults, only used if the whatsapp_settings row can't be read
// for some reason. The real, adjustable values live in Supabase and are
// edited from the Next.js app's /settings/whatsapp page.
const DEFAULTS = {
  min_delay_ms: 25_000,
  max_delay_ms: 90_000,
  daily_cap: 60,
  active_hours_start: 9,
  active_hours_end: 20,
  long_break_every_min: 8,
  long_break_every_max: 15,
  long_break_min_ms: 5 * 60_000,
  long_break_max_ms: 15 * 60_000,
};

async function getSettings() {
  const { data, error } = await supabase.from("whatsapp_settings").select("*").eq("id", 1).single();
  if (error || !data) {
    console.warn("[config] Falling back to default pacing settings:", error?.message);
    return DEFAULTS;
  }
  return data;
}

module.exports = { getSettings, DEFAULTS };
