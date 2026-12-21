import { db } from "./db.mjs";
for (const id of ["e8653ad3-e19d-44e0-9036-19b7b72df74d", "e047629b-4fb3-4b16-86a5-c7b42cd758bc"]) {
  const r = await db.from("investigation_catalogue").delete().eq("lab_partner_id", id).select("id");
  if (r.error) {
    console.log(id, "delete failed:", r.error.message, "-> switching off instead");
    const s = await db.from("investigation_catalogue").update({ active: false }).eq("lab_partner_id", id).select("id");
    console.log("  switched off:", s.data?.length, s.error?.message ?? "");
  } else console.log(id, "deleted:", r.data.length);
  const { count } = await db.from("investigation_catalogue").select("id", { count: "exact", head: true }).eq("lab_partner_id", id).eq("active", true);
  console.log("  active tests left:", count);
}
