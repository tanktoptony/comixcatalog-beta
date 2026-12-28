# Supabase auth emails

Supabase sends the sign-up confirmation itself, through Resend SMTP. Its subject and HTML live in the project's auth settings, not in this repo, so this folder keeps the copy we set there.

- `confirm-signup.html`: the sign-up confirmation, set Dec 28, 2026 when email confirmation went on (`mailer_autoconfirm` off). Subject: "Confirm your email to finish joining ComixCatalog". Link lifetime: `mailer_otp_exp` 86400 (24 hours).

To change it, edit the file here, then PATCH `mailer_templates_confirmation_content` (and `mailer_subjects_confirmation`) through the Management API: `PATCH https://api.supabase.com/v1/projects/<ref>/config/auth` with `SUPABASE_ACCESS_TOKEN`. Keep the founding sentence true: while passes remain, confirming claims one (`emailProvenAtSignup()` in `src/lib/foundingClaim.js`). Take it out once the 100 are gone.
