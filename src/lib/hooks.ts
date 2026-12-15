"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { supabaseBrowser } from "./supabase/client";
import { todayParisISO } from "./date";
import { computeStockLines, type StockLine } from "./stock";
import type { CatalogueItem, EventRow, TicketWithItems, Vendeur } from "./types";

// Ré-export pour compatibilité avec les composants important StockLine depuis ce module.
export type { StockLine } from "./stock";

export function useActiveEvent() {
  const [event, setEvent] = useState<EventRow | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    // Colonnes explicites : ne jamais inclure code_acces ici, ce hook est
    // utilisé par les écrans vendeur publics (voir EventCodeGate).
    const { data } = await supabaseBrowser
      .from("events")
      .select("id,nom,is_active,created_at")
      .eq("is_active", true)
      .maybeSingle();
    setEvent(data ?? null);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
    const channel = supabaseBrowser
      .channel(`events-active-${crypto.randomUUID()}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "events" }, () => load())
      .subscribe();
    return () => {
      supabaseBrowser.removeChannel(channel);
    };
  }, [load]);

  return { event, loading, reload: load };
}

export function useCatalogue(eventId: string | undefined) {
  const [items, setItems] = useState<CatalogueItem[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!eventId) {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const { data } = await supabaseBrowser
      .from("catalogue_items")
      .select("*")
      .eq("event_id", eventId)
      .order("designation", { ascending: true });
    setItems(data ?? []);
    setLoading(false);
  }, [eventId]);

  useEffect(() => {
    load();
  }, [load]);

  return { items, loading, reload: load };
}

export function useVendeurs(eventId: string | undefined) {
  const [vendeurs, setVendeurs] = useState<Vendeur[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!eventId) {
      setVendeurs([]);
      setLoading(false);
      return;
    }
    const { data } = await supabaseBrowser
      .from("vendeurs")
      .select("*")
      .eq("event_id", eventId)
      .order("ordre", { ascending: true });
    setVendeurs(data ?? []);
    setLoading(false);
  }, [eventId]);

  useEffect(() => {
    load();
    if (!eventId) return;
    const channel = supabaseBrowser
      .channel(`vendeurs-${eventId}-${crypto.randomUUID()}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "vendeurs", filter: `event_id=eq.${eventId}` }, () =>
        load()
      )
      .subscribe();
    return () => {
      supabaseBrowser.removeChannel(channel);
    };
  }, [eventId, load]);

  return { vendeurs, loading, reload: load };
}

export function useTodaySales(eventId: string | undefined) {
  const [tickets, setTickets] = useState<TicketWithItems[]>([]);
  const [loading, setLoading] = useState(true);
  const venteDate = todayParisISO();

  const load = useCallback(async () => {
    if (!eventId) {
      setTickets([]);
      setLoading(false);
      return;
    }
    const { data } = await supabaseBrowser
      .from("tickets")
      .select("*, ticket_items(*)")
      .eq("event_id", eventId)
      .eq("vente_date", venteDate)
      .order("numero", { ascending: false });
    setTickets((data ?? []) as TicketWithItems[]);
    setLoading(false);
  }, [eventId, venteDate]);

  useEffect(() => {
    load();
    if (!eventId) return;
    const channel = supabaseBrowser
      .channel(`sales-${eventId}-${venteDate}-${crypto.randomUUID()}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "tickets", filter: `event_id=eq.${eventId}` }, () =>
        load()
      )
      .on("postgres_changes", { event: "*", schema: "public", table: "ticket_items" }, () => load())
      .subscribe();
    return () => {
      supabaseBrowser.removeChannel(channel);
    };
  }, [eventId, venteDate, load]);

  return { tickets, loading, venteDate, reload: load };
}

// Stock restant par produit suivi (stock_initial renseigné) :
// restant = stock_initial - quantités vendues (tickets validés) - mouvements
// (vol/dotation/casse). Se rafraîchit en direct via Realtime sur les tickets
// et les mouvements, ainsi qu'au retour sur l'application ou du réseau (un
// téléphone en veille ne reçoit pas les évènements Realtime). Le calcul est partagé avec l'export (voir lib/stock.ts).
export function useStock(eventId: string | undefined) {
  const [stock, setStock] = useState<Map<string, StockLine>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const derniereDemande = useRef(0);

  const load = useCallback(async () => {
    if (!eventId) {
      setStock(new Map());
      setLoading(false);
      return;
    }

    const demande = ++derniereDemande.current;
    const [cat, tic, mvt] = await Promise.all([
      supabaseBrowser
        .from("catalogue_items")
        .select("reference, designation, stock_initial")
        .eq("event_id", eventId),
      supabaseBrowser
        .from("tickets")
        .select("statut, ticket_items(reference, quantite)")
        .eq("event_id", eventId)
        .eq("statut", "VALIDE"),
      supabaseBrowser.from("mouvements_stock").select("reference, quantite").eq("event_id", eventId),
    ]);

    // Réponse arrivée après une demande plus récente : elle est périmée.
    if (demande !== derniereDemande.current) return;
    // Lecture incomplète : garder le dernier stock connu plutôt que d'afficher un
    // calcul faux (sans les ventes, tout paraîtrait disponible).
    if (cat.error || tic.error || mvt.error) {
      setError(true);
      setLoading(false);
      return;
    }

    const ventes: { reference: string; quantite: number }[] = [];
    for (const t of tic.data) {
      const items = (t as { ticket_items?: { reference: string; quantite: number }[] }).ticket_items ?? [];
      ventes.push(...items);
    }

    const lines = computeStockLines(cat.data, ventes, mvt.data);
    setStock(new Map(lines.map((l) => [l.reference, l])));
    setError(false);
    setUpdatedAt(new Date());
    setLoading(false);
  }, [eventId]);

  useEffect(() => {
    load();
    if (!eventId) return;
    const channel = supabaseBrowser
      .channel(`stock-${eventId}-${crypto.randomUUID()}`)
      // tickets : une annulation ne modifie que le statut du ticket, pas ses lignes.
      // Ne jamais écouter ici une table absente de la publication supabase_realtime
      // (ex. catalogue_items) : Supabase refuse alors l'abonnement ENTIER, sans
      // erreur visible. Contrôlé par tests/sql/garde-fous.test.ts.
      .on("postgres_changes", { event: "*", schema: "public", table: "tickets", filter: `event_id=eq.${eventId}` }, () =>
        load()
      )
      .on("postgres_changes", { event: "*", schema: "public", table: "ticket_items" }, () => load())
      .on("postgres_changes", { event: "*", schema: "public", table: "mouvements_stock" }, () => load())
      .subscribe();
    const auRetour = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", auRetour);
    window.addEventListener("online", auRetour);
    return () => {
      document.removeEventListener("visibilitychange", auRetour);
      window.removeEventListener("online", auRetour);
      supabaseBrowser.removeChannel(channel);
    };
  }, [eventId, load]);

  return { stock, loading, error, updatedAt, reload: load };
}
