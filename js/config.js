// Public runtime configuration for MedBench Atlas.
// Safe to commit to a public GitHub Pages repository (NEVER put service_role keys here!).

export const APP_CONFIG = {
  // 1. From Supabase Dashboard -> medbench -> Project Settings -> Data API / API Keys
  //    Example URL: "https://abcdefghijklm.supabase.co"
  SUPABASE_URL: "",
  //    Example Key: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..." (anon / public key ONLY)
  SUPABASE_ANON_KEY: "",

  // 2. Optional contact email sent in OpenAlex / Crossref polite-pool query parameter
  POLITE_EMAIL: "",
};
