"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { BarcodeScanner } from "@/components/BarcodeScanner";
import { EventCodeGate } from "@/components/EventCodeGate";
import { useActiveEvent, useCatalogue, useStock } from "@/lib/hooks";
import { getTicketQueue } from "@/lib/offlineQueue";
import { filtrerProduits } from "@/lib/recherche";
import { STOCK_LOW_THRESHOLD, type StockLine } from "@/lib/stock";
import type { EventRow } from "@/lib/types";

// Stock restant, en consultation seule, pour tous les vendeurs. Le détail
// (initial, vendu, vols, casse) reste dans Admin → État du stock.
export default function StockPage() {
  const { event, loading } = useActiveEvent();

  if (loading) return <p className="p-6 text-center text-black/50">Chargement…</p>;

  if (!event) {
    return (
      <div className="mx-auto max-w-md p-6 text-center">
        <p className="font-semibold">Aucun événement actif.</p>
      </div>
    );
  }

  return (
    <EventCodeGate eventId={event.id}>
      <StockContent event={event} />
    </EventCodeGate>
  );
}

function StockContent({ event }: { event: EventRow }) {
  const { items, loading: catalogueLoading } = useCatalogue(event.id);
  const { stock, loading: stockLoading, error, updatedAt } = useStock(event.id);
  const { horsLigne, enAttente } = useReseau(event.id);
  const [query, setQuery] = useState("");
  const [scanning, setScanning] = useState(false);

  const produits = useMemo(() => filtrerProduits(items, query), [items, query]);

  function handleScan(code: string) {
    setScanning(false);
    const digits = code.replace(/\D/g, "");
    const item = items.find((i) => i.code_barre && i.code_barre === digits);
    if (item) setQuery(digits);
    else toast.error(`Code-barres non reconnu (${digits}). Cherche le produit par son nom.`);
  }

  if (catalogueLoading || stockLoading) return <p className="p-6 text-center text-black/50">Chargement…</p>;

  const heure = updatedAt?.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  // Sans aucune lecture réussie, ne rien affirmer sur les quantités.
  const stockInconnu = !updatedAt;

  return (
    <div className="mx-auto max-w-md space-y-3 p-4">
      <div>
        <h1 className="text-lg font-bold">Stock restant</h1>
        <p className="text-sm text-black/50">
          {event.nom}
          {heure && <> · à jour à {heure}</>}
        </p>
      </div>

      {(horsLigne || error) && (
        <p role="status" className="rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-900">
          ⚠️ Pas de connexion : {heure ? `stock affiché tel qu'il était à ${heure}` : "stock indisponible"}. Vérifie sur le
          stand.
        </p>
      )}
      {enAttente > 0 && (
        <p role="status" className="rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-900">
          ⚠️ {enAttente} vente{enAttente > 1 ? "s" : ""} de ce téléphone en attente d&apos;envoi, pas encore déduite
          {enAttente > 1 ? "s" : ""} du stock.
        </p>
      )}

      <div className="flex gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Nom ou référence…"
          aria-label="Rechercher un produit"
          className="min-w-0 flex-1 rounded-lg border border-black/15 bg-white px-4 py-3 text-base"
        />
        <button
          type="button"
          onClick={() => setScanning(true)}
          aria-label="Scanner un code-barre"
          className="shrink-0 rounded-lg border border-black/15 bg-white px-4 text-2xl"
        >
          📷
        </button>
      </div>

      {scanning && <BarcodeScanner onDetected={handleScan} onClose={() => setScanning(false)} />}

      {query.trim() && (
        <div className="flex items-center justify-between text-sm text-black/50">
          <span>
            {produits.length} produit{produits.length > 1 ? "s" : ""}
          </span>
          <button type="button" onClick={() => setQuery("")} className="px-2 py-1 underline">
            Tout afficher
          </button>
        </div>
      )}

      {produits.length === 0 ? (
        <p className="py-10 text-center text-sm text-black/50">
          {items.length === 0 ? "Aucun produit au catalogue de cet événement." : "Aucun produit trouvé."}
        </p>
      ) : (
        <ul className="divide-y divide-black/5 rounded-xl border border-black/10 bg-white">
          {produits.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="font-medium leading-tight">{p.designation}</p>
                <p className="mt-0.5 text-xs text-black/50">
                  {p.reference} · {Number(p.prix_ttc).toFixed(2)} €
                </p>
              </div>
              <Restant line={stock.get(p.reference)} inconnu={stockInconnu} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Restant({ line, inconnu }: { line?: StockLine; inconnu: boolean }) {
  if (inconnu) return <span className="shrink-0 text-sm text-black/40">?</span>;
  if (!line) return <span className="shrink-0 text-xs text-black/40">non suivi</span>;
  if (line.restant <= 0) return <span className="shrink-0 text-sm font-bold text-red-600">Rupture</span>;
  return (
    <span
      className={`shrink-0 text-right text-2xl font-bold tabular-nums ${
        line.restant <= STOCK_LOW_THRESHOLD ? "text-amber-600" : ""
      }`}
    >
      {line.restant}
    </span>
  );
}

// État du réseau de CE téléphone, et ses ventes pas encore transmises.
function useReseau(eventId: string) {
  const [horsLigne, setHorsLigne] = useState(false);
  const [enAttente, setEnAttente] = useState(0);

  useEffect(() => {
    const queue = getTicketQueue();
    const actualiser = () => {
      setHorsLigne(!navigator.onLine);
      setEnAttente(queue.getQueue().filter((q) => q.payload.event_id === eventId).length);
    };
    actualiser();
    const arreter = queue.onChange(actualiser);
    window.addEventListener("online", actualiser);
    window.addEventListener("offline", actualiser);
    return () => {
      arreter();
      window.removeEventListener("online", actualiser);
      window.removeEventListener("offline", actualiser);
    };
  }, [eventId]);

  return { horsLigne, enAttente };
}
