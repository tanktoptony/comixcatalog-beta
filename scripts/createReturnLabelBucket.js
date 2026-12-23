import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";

dotenv.config({ path: ".env.local", quiet: true });
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

(async () => {
  const { data: existing, error: getError } = await sb.storage.getBucket("return-labels");
  if (existing) {
    console.log("return-labels: already exists (private)");
    return;
  }
  if (getError && !/not found/i.test(getError.message)) throw getError;
  const { error } = await sb.storage.createBucket("return-labels", {
    public: false,
    fileSizeLimit: "4MB",
    allowedMimeTypes: ["application/pdf", "image/png", "image/jpeg"],
  });
  if (error) throw error;
  console.log("return-labels: created (private)");
})().catch((error) => {
  console.error("Bucket setup failed:", error.message || error);
  process.exit(1);
});
