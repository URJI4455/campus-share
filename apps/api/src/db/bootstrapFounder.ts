import "../env.js";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import { pool, transaction } from "../db.js";

function option(name: string) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1]?.trim() : undefined;
}

async function main() {
  if (
    process.env.NODE_ENV !== "production" ||
    process.env.FOUNDER_BOOTSTRAP_CONFIRM !== "BOOTSTRAP_FIRST_FOUNDER"
  )
    throw new Error(
      "Set NODE_ENV=production and FOUNDER_BOOTSTRAP_CONFIRM=BOOTSTRAP_FIRST_FOUNDER to proceed.",
    );
  if (process.env.DATABASE_SSL !== "true")
    throw new Error("DATABASE_SSL=true is required for Founder bootstrap.");
  let database: URL;
  try {
    database = new URL(process.env.DATABASE_URL ?? "");
  } catch {
    throw new Error("Set DATABASE_URL to the intended Supabase database.");
  }
  if (
    !["postgres:", "postgresql:"].includes(database.protocol) ||
    (!database.hostname.endsWith(".supabase.co") &&
      !database.hostname.endsWith(".pooler.supabase.com"))
  )
    throw new Error(
      "Founder bootstrap only accepts a Supabase PostgreSQL URL.",
    );

  const email = option("--email")?.toLowerCase();
  const requestedUsername = option("--username")?.toLowerCase();
  if (!email || !/^\S+@\S+\.\S+$/.test(email))
    throw new Error("Provide a valid operator email using --email.");
  if (requestedUsername && !/^[a-z0-9_]{3,20}$/.test(requestedUsername))
    throw new Error(
      "The optional --username must contain 3–20 letters, numbers, or underscores.",
    );

  const result = await transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(2026121701)");
    const founder = await client.query(
      `SELECT 1 FROM admin_role_assignments a JOIN admin_roles r ON r.id=a.role_id
       WHERE r.name='Founder' AND a.revoked_at IS NULL
         AND (a.expires_at IS NULL OR a.expires_at>now()) LIMIT 1 FOR UPDATE OF a`,
    );
    if (founder.rowCount)
      throw new Error(
        "An active Founder already exists; bootstrap was refused.",
      );

    const role = await client.query<any>(
      "SELECT id FROM admin_roles WHERE name='Founder'",
    );
    if (!role.rows[0])
      throw new Error(
        "Founder role is missing; apply database migrations first.",
      );

    let user = await client.query<any>(
      "SELECT id,status,email_verified_at FROM users WHERE email_canonical=$1 FOR UPDATE",
      [email],
    );
    let userId: string;
    let generatedPassword: string | undefined;
    if (user.rows[0]) {
      if (user.rows[0].status !== "active" || !user.rows[0].email_verified_at)
        throw new Error(
          "The account exists but is not active and email-verified; resolve it through the normal account flow first.",
        );
      userId = user.rows[0].id;
    } else {
      if (!requestedUsername)
        throw new Error(
          "For a new account, provide an unused --username of 3–20 letters, numbers, or underscores.",
        );
      const username = await client.query(
        "SELECT 1 FROM users WHERE username_canonical=$1 UNION ALL SELECT 1 FROM reserved_usernames WHERE username_canonical=$1 AND (released_at IS NULL OR released_at>now()) LIMIT 1",
        [requestedUsername],
      );
      if (username.rowCount)
        throw new Error("That username is already in use or reserved.");
      generatedPassword = randomBytes(32).toString("base64url");
      const passwordHash = await bcrypt.hash(generatedPassword, 12);
      const created = await client.query<any>(
        `INSERT INTO users(email,email_canonical,email_verified_at,username_canonical,username_display,password_hash,status)
         VALUES($1,$1,now(),$2,$2,$3,'active') RETURNING id`,
        [email, requestedUsername, passwordHash],
      );
      userId = created.rows[0].id;
      await client.query(
        "INSERT INTO student_profiles(user_id) VALUES($1) ON CONFLICT DO NOTHING",
        [userId],
      );
      await client.query(
        "INSERT INTO notification_preferences(user_id) VALUES($1) ON CONFLICT DO NOTHING",
        [userId],
      );
    }

    await client.query(
      "INSERT INTO admin_role_assignments(user_id,role_id,assigned_by) VALUES($1,$2,$1)",
      [userId, role.rows[0].id],
    );
    await client.query(
      `INSERT INTO admin_audit_log(actor_user_id,action,target_type,target_id,reason_code,before_after)
       VALUES($1,'founder.bootstrap','user',$1,'first_operator_bootstrap',$2::jsonb)`,
      [userId, JSON.stringify({ method: "one-time production CLI" })],
    );
    return { userId, generatedPassword };
  });

  console.log(
    `Founder operator provisioned for ${email} (user ${result.userId}).`,
  );
  console.log("The first sign-in must complete MFA setup.");
  if (result.generatedPassword) {
    console.log("One-time temporary password (shown once):");
    console.log(result.generatedPassword);
    console.log(
      "Store it safely, sign in, complete MFA, then change the password.",
    );
  } else {
    console.log("The existing verified account keeps its current password.");
  }
}

try {
  await main();
} finally {
  await pool.end();
}
