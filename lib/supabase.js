const { createClient } = require("@supabase/supabase-js");

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!url || !key) {
  throw new Error(
    "Missing Supabase env vars. Copy whatsapp-service/.env.example to whatsapp-service/.env and fill them in."
  );
}

const supabase = createClient(url, key, { auth: { persistSession: false } });

module.exports = { supabase };
