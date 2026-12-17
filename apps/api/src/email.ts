import { Resend } from "resend";

let client: Resend | undefined;
function getClient() {
  const key = process.env.RESEND_API_KEY;
  if (!key) return undefined;
  client ??= new Resend(key);
  return client;
}

export async function sendEmail(to: string, subject: string, html: string) {
  const resend = getClient();
  if (!resend) {
    if (process.env.NODE_ENV === "production")
      throw new Error("RESEND_API_KEY is required in production");
    console.info(`[dev email] to=${to} subject=${subject} (body redacted)`);
    return { id: `dev-${Date.now()}` };
  }
  const { data, error } = await resend.emails.send({
    from: process.env.EMAIL_FROM || "Campus Share <no-reply@example.edu>",
    to,
    subject,
    html,
  });
  if (error) throw new Error(error.message);
  return data;
}
