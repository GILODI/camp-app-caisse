import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compter, createDb, newEvent, reperes, sqlFile, vendre } from "../helpers/db";

// Remet close_day dans l'état de la production au 15/12/2026 : digest() avec un
// search_path limité à public, alors que Supabase la range dans « extensions ».
const enPanne = (db: PGlite) =>
  db.exec(
    sqlFile("migration_cloture.sql").match(/create or replace function public\.close_day[\s\S]*?\n\$\$;/)![0] +
      "\nalter function public.close_day(uuid, date, text) set search_path = public, pg_temp;"
  );

describe("migration_cloture_empreinte.sql", () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await createDb();
  });
  afterAll(async () => {
    await db.close();
  });

  it("répare la clôture, sans laisser de trace de son essai ni toucher aux ventes", async () => {
    await enPanne(db);
    const ev = await newEvent(db);
    const { aujourdhui } = await reperes(db);
    await vendre(db, ev);
    const cloturer = () => db.query("select * from public.close_day($1::uuid, $2::date, 'Alex')", [ev, aujourdhui]);
    await expect(cloturer()).rejects.toThrow(/function digest\(text, unknown\) does not exist/);

    const res = await db.exec(sqlFile("migration_cloture_empreinte.sql"));

    expect(res.at(-1)!.rows).toEqual([{ cloture: "OK", verrou_apres_cloture: "OK" }]);
    expect(await compter(db, "select 1 from public.events")).toBe(1);
    expect(await compter(db, "select 1 from public.tickets")).toBe(1);
    expect(await compter(db, "select 1 from public.clotures")).toBe(0);
    await expect(cloturer()).resolves.toBeDefined();
  });

  it("s'annule entièrement si la clôture ne marche toujours pas", async () => {
    const cassee = sqlFile("migration_cloture_empreinte.sql").replaceAll("sha256(convert_to(", "inconnue(convert_to(");
    await expect(db.exec(cassee)).rejects.toThrow(/inconnue/);
    await db.exec("rollback");
    const r = await db.query<{ src: string }>("select prosrc as src from pg_proc where proname = 'close_day'");
    expect(r.rows[0].src).toContain("sha256(convert_to(");
  });
});
