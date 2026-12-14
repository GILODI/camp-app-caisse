import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commeNavigateur, createDb, sqlFile } from "../helpers/db";

// Ce que la clé PUBLIQUE peut lire. Elle est envoyée à chaque navigateur : tout
// ce qu'elle lit, n'importe qui peut le lire.
//
// Défaut corrigé le 14/12/2026 : la policy de lecture publique de events ouvrait
// toutes les colonnes, code_acces compris. N'importe qui pouvait lire le code de
// l'événement actif, puis créer ou annuler des ventes.
describe("ce que le navigateur (clé publique) peut lire", () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await createDb();
    await db.query(
      "insert into public.events (nom, is_active, code_acces) values ('Événement actif', true, 'SECRET')"
    );
  });
  afterAll(async () => {
    await db.close();
  });

  describe("événements", () => {
    it("le code d'accès n'est PAS lisible", async () => {
      await expect(commeNavigateur(db, "select code_acces from public.events")).rejects.toThrow(/permission denied/);
    });

    it("une lecture « de tout » (select *) échoue, ce qui empêche de lire le code par ce biais", async () => {
      await expect(commeNavigateur(db, "select * from public.events")).rejects.toThrow(/permission denied/);
    });

    it("le code n'est pas atteignable indirectement (filtre ou tri sur la colonne)", async () => {
      await expect(
        commeNavigateur(db, "select id from public.events where code_acces = 'SECRET'")
      ).rejects.toThrow(/permission denied/);
    });

    // Les colonnes exactes lues par l'application (src/lib/hooks.ts et pages admin) :
    // si l'une d'elles devenait illisible, les écrans de vente tomberaient en panne.
    it("les colonnes nécessaires aux écrans restent lisibles", async () => {
      const r = await commeNavigateur<{ nom: string; is_active: boolean }>(
        db,
        "select id, nom, is_active, created_at, is_test from public.events where is_active"
      );
      expect(r).toHaveLength(1);
      expect(r[0].nom).toBe("Événement actif");
    });

    it("le navigateur ne peut toujours pas écrire dans events", async () => {
      await expect(
        commeNavigateur(db, "insert into public.events (nom) values ('pirate')")
      ).rejects.toThrow(/row-level security|permission denied/);
    });
  });

  it("les tickets restent lisibles (nécessaire au temps réel des ventes du jour)", async () => {
    await expect(commeNavigateur(db, "select id, numero from public.tickets")).resolves.toBeDefined();
  });

  it("les coordonnées des demandes de facture ne sont pas lisibles", async () => {
    const ev = (await db.query<{ id: string }>("select id from public.events limit 1")).rows[0].id;
    const t = await db.query<{ id: string }>(
      "insert into public.tickets (event_id, numero, vente_date, vendeur, mode_paiement, total_ttc) values ($1, 1, current_date, 'A', 'CB', 1) returning id",
      [ev]
    );
    await db.query(
      "insert into public.demandes_facture (ticket_id, event_id, client_nom, client_prenom, client_adresse, client_telephone) values ($1, $2, 'Dupont', 'Jean', 'x', '0')",
      [t.rows[0].id, ev]
    );
    // Aucune policy de lecture : la RLS ne renvoie aucune ligne au navigateur.
    expect(await commeNavigateur(db, "select client_nom from public.demandes_facture")).toEqual([]);
  });

  describe("migration_codes_acces_prives.sql", () => {
    it("peut être rejouée sans erreur, et laisse le code illisible", async () => {
      await expect(db.exec(sqlFile("migration_codes_acces_prives.sql"))).resolves.not.toThrow();
      await expect(commeNavigateur(db, "select code_acces from public.events")).rejects.toThrow(/permission denied/);
    });
  });
});
