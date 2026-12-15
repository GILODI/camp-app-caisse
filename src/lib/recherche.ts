// Comparaison de textes sans tenir compte des accents ni des majuscules.
export function normalize(s: string): string {
  return s
    .normalize("NFD")
    .replace(new RegExp("[\\u0300-\\u036f]", "g"), "")
    .toLowerCase();
}

// Produits dont la référence, la désignation ou le code-barre contient TOUS les
// mots cherchés, dans n'importe quel ordre (« plus sonic » trouve « SONIC ALU PLUS »).
export function filtrerProduits<T extends { reference: string; designation: string; code_barre: string | null }>(
  items: T[],
  query: string
): T[] {
  const mots = normalize(query).split(/\s+/).filter(Boolean);
  if (mots.length === 0) return items;
  return items.filter((i) => {
    const texte = normalize(`${i.reference} ${i.designation} ${i.code_barre ?? ""}`);
    return mots.every((m) => texte.includes(m));
  });
}
