// Public runtime configuration for MedBench Atlas.
// Safe to commit to a public GitHub Pages repository (NEVER put service_role keys here!).

export const APP_CONFIG = {
  // 1. From Supabase Dashboard -> medbench -> Project Settings -> Data API / API Keys
  //    MUST be the bare Project Origin ONLY (NO "/rest/v1" suffix!):
  //    Example URL: "https://abcdefghijklm.supabase.co"
  SUPABASE_URL: "https://douyrzqjcomyaprlgzff.supabase.co",
  //    Example Key: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..." (anon / public key ONLY)
  SUPABASE_ANON_KEY: "sb_publishable_x4yp4EP40CIDaJPjE_f3fg_BAqGkJwB",

  // 2. Optional contact email sent in OpenAlex / Crossref polite-pool query parameter
  POLITE_EMAIL: "maokang001@e.ntu.edu.sg",
};
