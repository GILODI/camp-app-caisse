// Prépare le catalogue d'un événement à partir d'un bon de commande du CRM.
//
//   npm run import:bc -- "<bon de commande.csv>" "<tarif de saison.xlsx>" [fichier de sortie.xlsx] [--exact]
//
// Entrées :
//   - le bon de commande exporté du CRM (CSV, encodage Windows-1252, séparateur « ; »),
//     dont le tableau porte les colonnes Référence / Désignation / EAN / Qté / P.U. / R / Montant HT ;
//   - le tarif de saison (onglet « Estrazione », colonnes BarCode / PRIX BRUT HT / PVC TTC).
// Sortie : un Excel dont l'onglet « Catalogue » s'importe tel quel dans Admin → Catalogue
// (colonnes reconnues automatiquement), un onglet « Saisie ERP » (HT avant remise à
// saisir pour retrouver le prix vendu) et un onglet « Contrôle ».
//
// Règle de prix : prix remisé calculé comme l'ERP (brut HT moins la remise, arrondi au
// centime EN HT, puis TVA 20 % arrondie au centime), puis arrondi à l'EURO INFÉRIEUR.
// Jamais au-dessus : le client paierait plus que la remise annoncée. Le prix brut HT est
// alors modifié dans l'ERP, remise inchangée. Avec --exact : pas d'arrondi. (L'ERP calculant la TVA sur le TOTAL d'une commande, un ticket de
// plusieurs articles peut différer d'un centime — inévitable.)
// Le PVC vient du tarif, par le code-barre : il ne vaut pas toujours brut HT × 1,2
// (32 exceptions sur 1 418 lignes dans le tarif FW26).
//
// Le dépôt est PUBLIC : ne jamais y commiter de bon de commande ni de tarif réels.

const fs = require("fs");
const path = require("path");

const TVA = 0.2;
const r2 = (n) => Math.round(n * 100 + 1e-9) / 100;
const num = (s) => {
  const t = String(s ?? "").replace(/[€\s ]/g, "").replace(",", ".");
  return t === "" ? NaN : Number(t);
};
const val = (x) => (x && typeof x === "object" ? (x.result ?? x.text) : x);

// Lit le texte d'un bon de commande du CRM et en extrait les lignes produit.
function lireBonCommande(texte) {
  const lignes = texte.split(/\r\n|\n|\r/).map((l) => l.split(";").map((c) => c.trim()));
  const iEntete = lignes.findIndex((l) => l[0] === "Référence");
  if (iEntete < 0) throw new Error("Ligne d'en-tête « Référence » introuvable : est-ce bien un bon de commande du CRM ?");
  const ent = lignes[iEntete];
  const col = (nom) => {
    const i = ent.indexOf(nom);
    if (i < 0) throw new Error(`Colonne « ${nom} » introuvable dans le bon de commande`);
    return i;
  };
  const C = { ref: col("Référence"), des: col("Désignation"), ean: col("EAN"), qte: col("Qté"), pu: col("P.U."), r: col("R"), mt: col("Montant HT") };
  const numero = (texte.match(/BON DE COMMANDE N\S*\s*(\d+)/) || [])[1] || null;

  const produits = [];
  for (const l of lignes.slice(iEntete + 1)) {
    // Une ligne produit a une référence ET un code-barre à 13 chiffres : le pied de
    // page (« 1800, Avenue… ») commence lui aussi par des chiffres.
    if (!/^\d{3,}/.test(l[C.ref] || "") || !/^\d{13}$/.test(l[C.ean] || "")) continue;
    produits.push({ ref: l[C.ref], des: l[C.des], ean: l[C.ean], qte: num(l[C.qte]), pu: num(l[C.pu]), r: num(l[C.r]), mt: num(l[C.mt]) });
  }
  return { numero, produits };
}

// HT avant remise à saisir dans l'ERP pour que la ligne donne `prixTTC`. Les mêmes
// formules sont écrites dans l'onglet « Saisie ERP ». Un prix sur six au centime près est
// inatteignable (ex. 0,45 €) ; tous les prix en euros ou en multiples de 10 centimes le sont.
function htASaisir(prixTTC, remise) {
  const brut = r2(r2(prixTTC / (1 + TVA)) / (1 - remise / 100));
  const netHT = r2(brut * (1 - remise / 100));
  return { brut, netHT, ttc: r2(netHT * (1 + TVA)) };
}

// Calcule prix de vente, PVC et alertes. `tarif` : Map code-barre -> { brutHT, pvc }.
// `euroInferieur` : arrondit le prix de vente à l'euro inférieur.
function calculer(produits, tarif, { euroInferieur = false } = {}) {
  return produits.map((p) => {
    const t = tarif.get(p.ean);
    const netBon = r2(p.pu * (1 - p.r / 100));
    const prixExact = r2(netBon * (1 + TVA));
    // Sous 1 €, arrondir donnerait un article gratuit : le prix exact est gardé.
    const arrondi = euroInferieur && prixExact >= 1;
    const prixTTC = arrondi ? Math.floor(prixExact + 1e-9) : prixExact;
    const saisie = prixTTC === prixExact ? { brut: p.pu, netHT: netBon, ttc: prixExact } : htASaisir(prixTTC, p.r);
    const netHT = saisie.netHT;
    const pvc = t ? r2(t.pvc) : r2(p.pu * (1 + TVA));
    const alertes = [];
    if (!t) alertes.push("ABSENT DU TARIF : PVC estimé (brut HT × 1,2), à vérifier");
    if (t && Math.abs(t.brutHT - p.pu) > 0.005) alertes.push(`prix brut HT différent du tarif (${t.brutHT})`);
    if (isFinite(p.mt) && p.qte > 0 && Math.abs(r2(netBon * p.qte) - p.mt) > 0.011) alertes.push(`montant HT du bon (${p.mt}) ≠ calcul (${r2(netBon * p.qte)})`);
    if (euroInferieur && !arrondi) alertes.push("prix inférieur à 1 € : non arrondi");
    if (prixExact - prixTTC > 0.05 * prixExact) alertes.push(`l'arrondi baisse le prix de plus de 5 % (${prixExact.toFixed(2)} → ${prixTTC.toFixed(2)}), à vérifier`);
    if (!(p.qte > 0)) alertes.push("quantité nulle ou illisible");
    if (!(p.r >= 0 && p.r < 100)) alertes.push("remise illisible");
    return { ...p, netHT, prixExact, prixTTC, brutASaisir: saisie.brut, ttcERP: saisie.ttc, pvc, remiseTicket: Math.round((1 - prixTTC / pvc) * 100), alertes };
  });
}

// Totaux si tout est vendu : ce que l'app encaisse, et ce que l'ERP calcule
// (TVA sur le total HT).
function totaux(resultats) {
  const totHT = r2(resultats.reduce((a, x) => a + r2(x.netHT * x.qte), 0));
  const erp = r2(totHT + r2(totHT * TVA));
  const app = r2(resultats.reduce((a, x) => a + r2(x.prixTTC * x.qte), 0));
  return { app, erp, ecart: r2(app - erp) };
}

async function lireTarif(E, fichier) {
  const wb = new E.Workbook();
  await wb.xlsx.readFile(fichier);
  const s = wb.getWorksheet("Estrazione");
  if (!s) throw new Error("Onglet « Estrazione » introuvable dans le tarif");
  let hIdx = 0;
  s.eachRow((row, i) => {
    if (!hIdx && val(row.getCell(1).value) === "Référence") hIdx = i;
  });
  const H = {};
  s.getRow(hIdx).eachCell((c, i) => {
    H[String(val(c.value)).trim()] = i;
  });
  for (const k of ["BarCode", "PRIX BRUT HT", "PVC TTC"]) if (!H[k]) throw new Error(`Colonne « ${k} » introuvable dans le tarif`);
  const tarif = new Map();
  s.eachRow((row, i) => {
    if (i <= hIdx) return;
    const ean = String(val(row.getCell(H["BarCode"]).value) ?? "").trim();
    if (ean) tarif.set(ean, { brutHT: Number(val(row.getCell(H["PRIX BRUT HT"]).value)), pvc: Number(val(row.getCell(H["PVC TTC"]).value)) });
  });
  return tarif;
}

async function ecrireExcel(E, resultats, sortie) {
  const out = new E.Workbook();
  // Intitulés choisis pour la détection automatique de l'import (src/lib/catalogueParser.ts) :
  // le PVC doit s'appeler exactement « PVC » (« PVC TTC » ne serait pas reconnu).
  const imp = out.addWorksheet("Catalogue");
  imp.columns = [
    { header: "Référence", key: "ref", width: 14 },
    { header: "Désignation", key: "des", width: 40 },
    { header: "PVC", key: "pvc", width: 11 },
    { header: "Prix remisé TTC", key: "prix", width: 16 },
    { header: "Stock initial", key: "stock", width: 13 },
    { header: "Code-barre", key: "ean", width: 16 },
  ];
  for (const x of resultats) imp.addRow({ ref: x.ref, des: x.des, pvc: x.pvc, prix: x.prixTTC, stock: x.qte, ean: x.ean });
  imp.getRow(1).font = { bold: true };
  imp.getColumn("pvc").numFmt = imp.getColumn("prix").numFmt = '#,##0.00 "€"';
  imp.getColumn("ean").numFmt = "@";

  // Formules : si le prix de vente est modifié dans « Catalogue », le HT à saisir suit.
  const erp = out.addWorksheet("Saisie ERP", { views: [{ state: "frozen", ySplit: 1 }] });
  erp.columns = [
    { header: "Référence", key: "ref", width: 12 }, { header: "Désignation", key: "des", width: 34 },
    { header: "Prix exact après remise", key: "exact", width: 23 }, { header: "Prix de vente TTC", key: "prix", width: 18 },
    { header: "Remise ERP", key: "r", width: 12 }, { header: "HT AVANT REMISE À SAISIR", key: "brut", width: 27 },
    { header: "TTC obtenu dans l'ERP", key: "ttc", width: 22 }, { header: "Vérification", key: "ok", width: 46 },
  ];
  resultats.forEach((x, i) => {
    const n = i + 2;
    // Prix inchangé : brut du bon tel quel, pour ne rien modifier inutilement dans l'ERP.
    erp.addRow({
      ref: x.ref, des: x.des, exact: x.prixExact, r: x.r / 100,
      prix: { formula: `Catalogue!D${n}`, result: x.prixTTC },
      brut: { formula: `IF(D${n}=C${n},${x.pu},ROUND(ROUND(D${n}/1.2,2)/(1-E${n}),2))`, result: x.brutASaisir },
      ttc: { formula: `ROUND(ROUND(F${n}*(1-E${n}),2)*1.2,2)`, result: x.ttcERP },
      ok: {
        formula: `IF(ROUND(G${n}-D${n},2)<>0,"Prix impossible dans l'ERP : changer d'un centime",IF(D${n}>C${n},"Au-dessus de la remise annoncée","OK"))`,
        result: r2(x.ttcERP - x.prixTTC) !== 0 ? "Prix impossible dans l'ERP : changer d'un centime" : "OK",
      },
    });
  });
  erp.getRow(1).font = { bold: true };
  for (const k of ["exact", "prix", "brut", "ttc"]) erp.getColumn(k).numFmt = '#,##0.00 "€"';
  erp.getColumn("r").numFmt = "0.##%";
  erp.getColumn("brut").eachCell((c) => {
    c.font = { bold: true };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF2CC" } };
  });

  const ctl = out.addWorksheet("Contrôle");
  ctl.columns = [
    { header: "Référence", key: "ref", width: 12 }, { header: "Désignation", key: "des", width: 34 },
    { header: "Qté", key: "qte", width: 6 }, { header: "Brut HT (bon)", key: "pu", width: 13 },
    { header: "Remise %", key: "r", width: 9 }, { header: "Net HT (ERP)", key: "net", width: 13 },
    { header: "Prix TTC vendu", key: "ttc", width: 14 }, { header: "PVC (tarif)", key: "pvc", width: 12 },
    { header: "Remise affichée ticket", key: "rt", width: 20 }, { header: "Alerte", key: "al", width: 50 },
  ];
  for (const x of resultats) {
    ctl.addRow({ ref: x.ref, des: x.des, qte: x.qte, pu: x.pu, r: x.r, net: x.netHT, ttc: x.prixTTC, pvc: x.pvc, rt: `${x.remiseTicket} %`, al: x.alertes.join(" ; ") || "OK" });
  }
  ctl.getRow(1).font = { bold: true };
  const t = totaux(resultats);
  ctl.addRow({});
  ctl.addRow({ des: "Total si tout est vendu — encaissé par l'app", ttc: t.app });
  ctl.addRow({ des: "Total ERP (TVA calculée sur le total HT)", ttc: t.erp });
  ctl.addRow({ des: "Écart (normal : arrondi de la TVA de l'ERP)", ttc: t.ecart });
  await out.xlsx.writeFile(sortie);
  return t;
}

async function main() {
  const args = process.argv.slice(2);
  const exact = args.includes("--exact");
  const [csv, tarifFichier, sortieArg] = args.filter((a) => a !== "--exact");
  if (!csv || !tarifFichier) {
    console.error('Usage : npm run import:bc -- "<bon de commande.csv>" "<tarif.xlsx>" [sortie.xlsx] [--exact]');
    process.exit(1);
  }
  const E = require("exceljs");
  const { numero, produits } = lireBonCommande(new TextDecoder("windows-1252").decode(fs.readFileSync(csv)));
  if (produits.length === 0) throw new Error("Aucune ligne produit trouvée dans le bon de commande");
  const resultats = calculer(produits, await lireTarif(E, tarifFichier), { euroInferieur: !exact });
  const sortie = sortieArg || path.join(path.dirname(path.resolve(csv)), `Import_catalogue_BC${numero || ""}.xlsx`);
  const t = await ecrireExcel(E, resultats, sortie);

  console.log(`Bon de commande n° ${numero ?? "?"} : ${resultats.length} produit(s)`);
  for (const x of resultats) {
    console.log(`  ${x.ref.padEnd(9)} ${x.des.padEnd(32)} qté ${x.qte}  PVC ${x.pvc.toFixed(2)}  vendu ${x.prixTTC.toFixed(2)} (exact ${x.prixExact.toFixed(2)})  HT à saisir ${x.brutASaisir.toFixed(2)}  « Remise ${x.remiseTicket}% »  ${x.alertes.join(" ; ") || "OK"}`);
  }
  console.log(`Si tout est vendu : app ${t.app.toFixed(2)} € | ERP ${t.erp.toFixed(2)} € | écart ${t.ecart.toFixed(2)} €`);
  const nbAlertes = resultats.filter((x) => x.alertes.length).length;
  if (nbAlertes) console.log(`ATTENTION : ${nbAlertes} ligne(s) en alerte, voir l'onglet « Contrôle » avant d'importer.`);
  console.log(`Fichier prêt à importer : ${sortie}`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error("ERREUR :", e.message);
    process.exit(1);
  });
}

module.exports = { lireBonCommande, calculer, totaux, htASaisir, ecrireExcel };
