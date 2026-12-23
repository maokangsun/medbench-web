// Review switch and changes to one's own papers (functions in supabase/schema.sql).
// Kept apart from supabase-client.js: right after an update a browser may still hold the old copy of that
// file, and importing a name it does not have would stop the whole page.

import { getSupabase } from "./supabase-client.js";

async function rpc(name, args) {
  const sb = await getSupabase();
  const { data, error } = await sb.rpc(name, args);
  if (error) throw error;
  return data;
}

// true: a new paper waits for an admin. Also assumed when the database has no switch yet.
export async function fetchReviewRequired() {
  try {
    return (await rpc("site_config")).review_required !== false;
  } catch (err) {
    if (err.code === "PGRST202") return true;
    throw err;
  }
}

export const setReviewRequired = on => rpc("admin_set_review_required", { p_on: on });
export const updateSubmission = (id, fields) => rpc("update_submission", { p_id: id, p: fields });
