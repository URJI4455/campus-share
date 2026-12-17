import "../env.js";
import bcrypt from "bcryptjs";
import { pool } from "../db.js";

const demo =
  process.env.ALLOW_DEMO_SEED === "true" &&
  process.env.NODE_ENV !== "production";
const { rows: uniRows } = await pool.query(
  `INSERT INTO universities(name,code) VALUES('Haramaya University','HU') ON CONFLICT(code) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
);
const uni = uniRows[0].id;
const campusIds: Record<string, string> = {};
for (const name of ["Main", "HIT", "Station"]) {
  const { rows } = await pool.query(
    `INSERT INTO campuses(university_id,name) VALUES($1,$2) ON CONFLICT(university_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
    [uni, name],
  );
  campusIds[name] = rows[0].id;
}

// Official HU campuses and academic units, sourced from:
// https://www.haramaya.edu.et/haramaya-university/campuses/
// https://www.haramaya.edu.et/freshmandirectorate/academic-program/freshman-undergraduate-academic-programs/
// https://www.haramaya.edu.et/cci/about/
// https://www.haramaya.edu.et/hit/academics/
// https://www.haramaya.edu.et/cvm/
// Campus scope and exact unit selection are intentionally limited to the MVP.
const officialUnits = [
  {
    campus: "Main",
    classification: "College of Agriculture and Environmental Sciences",
    names: [
      "Agribusiness and Value Chain Management",
      "Agricultural Economics",
      "Animal Sciences",
      "Environmental Sciences",
      "Natural Resources Management",
      "Plant Sciences",
      "Range Ecology and Biodiversity",
      "Rural Development and Agricultural Extension",
    ],
  },
  {
    campus: "Main",
    classification: "College of Computing and Informatics",
    names: [
      "Computer Science",
      "Information Science",
      "Information System",
      "Information Technology",
      "Software Engineering",
      "Statistics",
    ],
  },
  {
    campus: "Main",
    classification: "College of Natural and Computational Sciences",
    names: [
      "Biology",
      "Chemistry",
      "Mathematics",
      "Molecular Biology and Biotechnology",
      "Physics",
    ],
  },
  {
    campus: "Main",
    classification: "College of Business and Economics",
    names: [
      "Accounting and Finance",
      "Cooperatives",
      "Economics",
      "Management",
      "Public Administration and Development Management",
    ],
  },
  {
    campus: "Main",
    classification: "College of Social Sciences and Humanities",
    names: [
      "Afaan Oromoo and Literature",
      "English Language and Literature",
      "French Language and Literature",
      "Geography and Environmental Studies",
      "Gender and Development Studies",
      "Journalism and Mass Communication",
      "Sociology",
    ],
  },
  {
    campus: "Main",
    classification: "College of Education and Behavioural Sciences",
    names: [
      "Adult Education and Community Development",
      "Curriculum and Teachers’ Professional Development Studies",
      "Educational Planning and Management",
      "Psychology",
      "Special Needs and Inclusive Education",
    ],
  },
  { campus: "Main", classification: "College of Law", names: ["Law"] },
  {
    campus: "Main",
    classification: "Sport Science Academy",
    names: ["Sport Sciences"],
  },
  {
    campus: "HIT",
    classification: "Haramaya Institute of Technology",
    names: [
      "Agricultural Engineering",
      "Chemical Engineering",
      "Civil Engineering",
      "Electrical and Computer Engineering",
      "Food Science and Post-Harvest Technology",
      "Food Technology and Process Engineering",
      "Automotive Engineering",
      "Biomedical Engineering",
      "Hydraulics and Water Resource Engineering",
      "Mechanical Engineering",
      "Water Resources and Irrigation Engineering",
      "Water Supply and Environmental Engineering",
    ],
  },
  {
    campus: "Station",
    classification: "College of Veterinary Medicine",
    names: ["College of Veterinary Medicine"],
  },
];
for (const group of officialUnits)
  for (const name of group.names)
    await pool.query(
      `INSERT INTO academic_units(university_id,campus_id,name,classification,catalogue_status,is_active)
       VALUES($1,$2,$3,$4,'confirmed',true)
       ON CONFLICT(university_id,campus_id,name) DO UPDATE
       SET classification=EXCLUDED.classification`,
      [uni, campusIds[group.campus], name, group.classification],
    );

// Remove only the old synthetic reference rows created by prior versions.
await pool.query(
  `UPDATE academic_units SET is_active=false,catalogue_status='inactive'
   WHERE university_id=$1 AND name='DEMO ONLY - Academic Unit'`,
  [uni],
);
await pool.query(
  `UPDATE categories SET is_active=false WHERE name LIKE 'DEMO - %'`,
);

// Candidate service taxonomy is platform data, not an HU academic catalogue.
const candidateCategories = {
  marketplace: [
    "Books & Study Materials",
    "Electronics",
    "Clothing",
    "Furniture",
    "Household Items",
    "Other",
  ],
  lost_found: [
    "ID Cards",
    "Wallets",
    "Keys",
    "Electronics",
    "Books & Study Materials",
    "Bags",
    "Clothing",
    "Other",
  ],
};
for (const [module, names] of Object.entries(candidateCategories))
  for (const name of names) {
    await pool.query(
      `INSERT INTO categories(module,name)
       SELECT $1,$2 WHERE NOT EXISTS(
         SELECT 1 FROM categories WHERE module=$1 AND name=$2 AND parent_id IS NULL
       )`,
      [module, name],
    );
  }

const roleRows = await pool.query("SELECT id,name FROM admin_roles");
const roles = Object.fromEntries(roleRows.rows.map((r: any) => [r.name, r.id]));
const permissionRows = await pool.query(
  "SELECT id,permission_key FROM admin_permissions",
);
const permissions = Object.fromEntries(
  permissionRows.rows.map((r: any) => [r.permission_key, r.id]),
);
const rolePerms: Record<string, string[]> = {
  Founder: Object.keys(permissions),
  "Moderator / General Admin": [
    "reports.review",
    "content.remove",
    "analytics.view",
  ],
};
for (const [role, keys] of Object.entries(rolePerms))
  for (const key of keys) {
    await pool.query(
      "INSERT INTO admin_role_permissions(role_id,permission_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
      [roles[role], permissions[key]],
    );
  }
if (demo) {
  const { rows: unitRows } = await pool.query(
    `SELECT id FROM academic_units WHERE university_id=$1 AND campus_id=$2 AND name='Computer Science' AND is_active=true AND catalogue_status='confirmed'`,
    [uni, campusIds.Main],
  );
  const unitId = unitRows[0].id;
  const credentials = [
    {
      email: "founder@campus-share.test",
      username: "founder_demo",
      password: "CampusShare!2026",
      role: "Founder",
      verified: true,
    },
    {
      email: "moderator@campus-share.test",
      username: "moderator_demo",
      password: "CampusShare!2026",
      role: "Moderator / General Admin",
      verified: true,
    },
    {
      email: "student@campus-share.test",
      username: "student_demo",
      password: "CampusShare!2026",
      role: null,
      verified: true,
    },
    {
      email: "unverified@campus-share.test",
      username: "new_student_demo",
      password: "CampusShare!2026",
      role: null,
      verified: false,
    },
  ];
  const ids: Record<string, string> = {};
  for (const user of credentials) {
    const hash = await bcrypt.hash(user.password, 12);
    const { rows } = await pool.query<any>(
      `INSERT INTO users(email,email_canonical,email_verified_at,username_canonical,username_display,password_hash,status)
      VALUES($1,$1,now(),$2,$2,$3,'active') ON CONFLICT(email_canonical) DO UPDATE SET email_verified_at=now(),status='active' RETURNING id`,
      [user.email, user.username, hash],
    );
    const id = rows[0].id;
    ids[user.email] = id;
    await pool.query(
      `INSERT INTO student_profiles(user_id,verification_status,university_id,campus_id,academic_unit_id,batch,bio)
      VALUES($1,$2,$3,$4,$5,'2nd Year','Demo seed account') ON CONFLICT(user_id) DO UPDATE SET verification_status=EXCLUDED.verification_status`,
      [
        id,
        user.verified ? "verified" : "unverified",
        uni,
        campusIds.Main,
        unitId,
      ],
    );
    await pool.query(
      "INSERT INTO notification_preferences(user_id) VALUES($1) ON CONFLICT DO NOTHING",
      [id],
    );
    if (user.role) {
      await pool.query(
        "UPDATE admin_role_assignments SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL",
        [id],
      );
      await pool.query(
        `INSERT INTO admin_role_assignments(user_id,role_id,assigned_by) VALUES($1,$2,$1)`,
        [id, roles[user.role]],
      );
    }
  }
  const { rows: catRows } = await pool.query(
    "SELECT id,module FROM categories WHERE name='Books & Study Materials' AND is_active=true ORDER BY module",
  );
  const market = catRows.find((r: any) => r.module === "marketplace")?.id;
  const lf = catRows.find((r: any) => r.module === "lost_found")?.id;
  const desc =
    "Demo listing seeded for local development. This example record is not a real offer and must not be used to arrange a purchase, payment, loan, meeting, or transfer. The sample helps developers check layout and filtering before HU catalogue content is formally confirmed. Contact details shown here belong only to the demo seed.";
  if (market) {
    await pool.query(
      `INSERT INTO marketplace_listings(owner_user_id,campus_id,category_id,listing_type,title,description,price_etb,contact_telegram_private,expires_at)
    SELECT $1,$2,$3,'wanted_buy','DEMO - Used academic book', $4,100,'@student_demo',now()+interval '30 days'
    WHERE NOT EXISTS(SELECT 1 FROM marketplace_listings WHERE title='DEMO - Used academic book')`,
      [ids["student@campus-share.test"], campusIds.Main, market, desc],
    );
  }
  if (lf) {
    await pool.query(
      `INSERT INTO lost_found_reports(owner_user_id,campus_id,category_id,report_type,item_name,description,location_text,event_date,contact_telegram_private,expires_at)
    SELECT $1,$2,$3,'lost','DEMO - Notebook', $4,'DEMO location',current_date,'@student_demo',now()+interval '30 days'
    WHERE NOT EXISTS(SELECT 1 FROM lost_found_reports WHERE item_name='DEMO - Notebook')`,
      [ids["student@campus-share.test"], campusIds.Main, lf, desc],
    );
  }
  console.log(
    "Demo seed active. HU reference data is official-source data; demo accounts and sample posts are synthetic.",
  );
  console.log(
    "Demo users: founder@campus-share.test, moderator@campus-share.test, student@campus-share.test, unverified@campus-share.test",
  );
  console.log("Shared demo password: CampusShare!2026");
} else {
  console.log(
    `HU reference seed complete: ${Object.values(campusIds).length} MVP campuses, ${officialUnits.reduce((n, group) => n + group.names.length, 0)} academic units, and candidate marketplace/Lost & Found categories. Synthetic demo accounts remain disabled.`,
  );
}
await pool.end();
