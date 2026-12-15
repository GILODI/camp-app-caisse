import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildCatalogueItems, guessMapping, parseSpreadsheet, type ColumnMapping } from "@/lib/catalogueParser";

// Données FICTIVES : le dépôt est public, aucun bon de commande ni tarif réel ici.
const require = createRequire(import.meta.url);
const { lireBonCommande, calculer, totaux, htASaisir, ecrireExcel } = require("../../scripts/import-bon-commande.cjs");

// Même mise en page que l'export du CRM : en-tête société, lignes vides, pied de page.
const BON = [
  ";;;;;;;;;SARL Exemple;;",
  "BON DE COMMANDE N° 1234",
  "VOTRE REFERENCE;;;REPRESENTANT",
  "Référence;;Désignation;;;EAN;;;;Qté;;P.U.;;R;;Montant HT;;;Date livr.",
  "1001 ;;BATON A  ;;;1111111111111;;;;1,00;;75,00 €;;38,00;;46,50 €;;;07/12/2026",
  "",
  "1002 ;;BATON B  ;;;2222222222222;;;;1,00;;104,17 €;;38,00;;64,59 €;;;07/12/2026",
  "",
  "1003 S2;;CASQUE 48-58 cm - Grey  ;;;3333333333333;;;;2,00;;54,17 €;;38,00;;67,18 €;;;07/12/2026",
  "",
  ";PAIEMENT;;CB",
  ";;;;;;;;;;;;Total HT;;;;;178,27 €",
  "1800, Avenue Exemple - 74000 Ville;;;;;;;;;Tel. 00",
].join("\r\n");

const TARIF = new Map([
  ["1111111111111", { brutHT: 75, pvc: 90 }],
  ["2222222222222", { brutHT: 104.17, pvc: 125.004 }], // PVC non arrondi, comme dans le vrai tarif
  ["3333333333333", { brutHT: 54.17, pvc: 65.004 }],
]);

describe("import d'un bon de commande du CRM", () => {
  it("lit les lignes produit, et seulement elles (le pied de page « 1800, Avenue… » est ignoré)", () => {
    const { numero, produits } = lireBonCommande(BON);
    expect(numero).toBe("1234");
    expect(produits.map((p: { ref: string }) => p.ref)).toEqual(["1001", "1002", "1003 S2"]);
    expect(produits[2]).toMatchObject({ des: "CASQUE 48-58 cm - Grey", ean: "3333333333333", qte: 2, pu: 54.17, r: 38 });
  });

  it("refuse un fichier qui n'est pas un bon de commande", () => {
    expect(() => lireBonCommande("a;b;c\n1;2;3")).toThrow(/Référence/);
  });

  it("calcule le prix de vente exactement comme l'ERP : remise sur le HT, arrondi en HT, puis TVA", () => {
    const res = calculer(lireBonCommande(BON).produits, TARIF);
    // 104,17 × 0,62 = 64,5854 → 64,59 HT → 77,508 → 77,51 TTC (et non 77,50 = 125 × 0,62)
    expect(res.map((x: { prixTTC: number }) => x.prixTTC)).toEqual([55.8, 77.51, 40.31]);
    expect(res.map((x: { netHT: number }) => x.netHT)).toEqual([46.5, 64.59, 33.59]);
  });

  it("prend le PVC dans le tarif (par code-barre), arrondi au centime", () => {
    const res = calculer(lireBonCommande(BON).produits, TARIF);
    expect(res.map((x: { pvc: number }) => x.pvc)).toEqual([90, 125, 65]);
    expect(res.every((x: { alertes: string[] }) => x.alertes.length === 0)).toBe(true);
  });

  it("le PVC du tarif prime sur brut HT × 1,2 quand ils diffèrent (cas réels du tarif)", () => {
    const tarif = new Map(TARIF);
    tarif.set("1111111111111", { brutHT: 75, pvc: 95 }); // un PVC fixé à part
    const res = calculer(lireBonCommande(BON).produits, tarif);
    expect(res[0].pvc).toBe(95);
  });

  it("signale un produit absent du tarif, avec un PVC estimé", () => {
    const tarif = new Map(TARIF);
    tarif.delete("2222222222222");
    const res = calculer(lireBonCommande(BON).produits, tarif);
    expect(res[1].pvc).toBe(125);
    expect(res[1].alertes.join()).toMatch(/ABSENT DU TARIF/);
  });

  it("signale un prix brut du bon différent de celui du tarif", () => {
    const tarif = new Map(TARIF);
    tarif.set("1111111111111", { brutHT: 70, pvc: 84 });
    expect(calculer(lireBonCommande(BON).produits, tarif)[0].alertes.join()).toMatch(/différent du tarif/);
  });

  it("vérifie le montant HT du bon, quantités comprises", () => {
    const res = calculer(lireBonCommande(BON).produits, TARIF);
    expect(res[2].alertes).toEqual([]); // 2 × 33,59 = 67,18 : conforme
    const faux = lireBonCommande(BON.replace("67,18 €", "70,00 €")).produits;
    expect(calculer(faux, TARIF)[2].alertes.join()).toMatch(/montant HT du bon/);
  });

  it("le ticket affichera la remise du bon de commande", () => {
    const res = calculer(lireBonCommande(BON).produits, TARIF);
    expect(res.map((x: { remiseTicket: number }) => x.remiseTicket)).toEqual([38, 38, 38]);
  });

  it("totaux : l'écart avec l'ERP se limite à l'arrondi de la TVA", () => {
    const t = totaux(calculer(lireBonCommande(BON).produits, TARIF));
    // HT : 46,50 + 64,59 + 67,18 = 178,27 → ERP : 178,27 + 35,65 = 213,92
    expect(t.erp).toBe(213.92);
    expect(t.app).toBe(55.8 + 77.51 + 2 * 40.31);
    expect(Math.abs(t.ecart)).toBeLessThanOrEqual(0.02);
  });
});

describe("prix à l'euro inférieur", () => {
  type R = { prixTTC: number; prixExact: number; brutASaisir: number; ttcERP: number; remiseTicket: number; alertes: string[] };
  const arrondis = (bon = BON): R[] => calculer(lireBonCommande(bon).produits, TARIF, { euroInferieur: true });

  it("arrondit toujours vers le bas, et donne le HT à saisir qui retrouve ce prix", () => {
    const res = arrondis();
    expect(res.map((x) => x.prixTTC)).toEqual([55, 77, 40]);
    expect(res.map((x) => x.brutASaisir)).toEqual([73.92, 103.5, 53.76]);
    expect(res.map((x) => x.ttcERP)).toEqual([55, 77, 40]);
    expect(res.flatMap((x) => x.alertes)).toEqual([]); // le montant du bon reste comparé au prix d'origine
  });

  it("le HT à saisir est juste pour tous les prix en euros, quelle que soit la remise", () => {
    for (const remise of [0, 10, 25, 30, 33.33, 38, 40, 50, 60])
      for (let prix = 1; prix <= 1000; prix++) expect(htASaisir(prix, remise).ttc).toBe(prix);
  });

  it("un article à moins d'un euro ne devient pas gratuit", () => {
    const x = arrondis(BON.replace("75,00 €", "1,00 €").replace("46,50 €", "0,62 €"))[0];
    expect(x.prixTTC).toBe(0.74);
    expect(x.alertes.join()).toMatch(/inférieur à 1 €/);
  });

  it("signale un arrondi qui baisse le prix de plus de 5 %", () => {
    const x = arrondis(BON.replace("75,00 €", "2,50 €").replace("46,50 €", "1,55 €"))[0];
    expect([x.prixExact, x.prixTTC]).toEqual([1.86, 1]);
    expect(x.alertes.join()).toMatch(/plus de 5 %/);
  });

  it("l'Excel produit s'importe dans l'application avec les prix arrondis", async () => {
    const dossier = mkdtempSync(join(tmpdir(), "bc-"));
    try {
      const f = join(dossier, "import.xlsx");
      await ecrireExcel(ExcelJS, arrondis(), f);
      const { headers, rows } = await parseSpreadsheet(readFileSync(f), "import.xlsx");
      const { items, errors } = buildCatalogueItems(rows, guessMapping(headers) as ColumnMapping);
      expect(errors).toEqual([]);
      expect(items.map((i) => [i.prix_ttc, i.pvp_ttc, i.stock_initial, i.code_barre])).toEqual([
        [55, 90, 1, "1111111111111"], [77, 125, 1, "2222222222222"], [40, 65, 2, "3333333333333"],
      ]);
    } finally {
      rmSync(dossier, { recursive: true, force: true });
    }
  });
});
