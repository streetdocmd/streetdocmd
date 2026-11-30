import { db } from "./db.mjs";
const { data: labs } = await db.from("lab_partners").select("id,name,active,email");
for (const l of labs) {
  const { count } = await db.from("investigation_catalogue").select("id", { count: "exact", head: true }).eq("lab_partner_id", l.id);
  const { count: z } = await db.from("investigation_catalogue").select("id", { count: "exact", head: true }).eq("lab_partner_id", l.id).or("price.is.null,price.eq.0");
  console.log(l.name, "| active:", l.active, "| tests:", count, "| zero/blank price:", z, "| test account:", (l.email || "").endsWith("@streetdocmd.test"));
}
