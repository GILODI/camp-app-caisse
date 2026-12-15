import { describe, expect, it } from "vitest";
import { filtrerProduits } from "./recherche";

const produits = [
  { reference: "1001", designation: "BÂTON ALU PLUS", code_barre: "1111111111111" },
  { reference: "1002 S2", designation: "Casque Grey", code_barre: null },
];
const refs = (q: string) => filtrerProduits(produits, q).map((p) => p.reference);

describe("recherche de produits (onglet Stock)", () => {
  it("sans recherche, affiche tout le catalogue", () => expect(refs("  ")).toEqual(["1001", "1002 S2"]));
  it("ignore accents et majuscules", () => expect(refs("baton")).toEqual(["1001"]));
  it("accepte les mots dans le désordre, tous requis", () => {
    expect(refs("plus bâton")).toEqual(["1001"]);
    expect(refs("plus casque")).toEqual([]);
  });
  it("trouve par référence et par code-barre", () => {
    expect(refs("1002")).toEqual(["1002 S2"]);
    expect(refs("1111111111111")).toEqual(["1001"]);
  });
});
