-- ============================================================================
-- Les codes d'accès des événements ne sont plus lisibles publiquement.
--
-- Le défaut : la table events a une policy de lecture publique (nécessaire pour
-- que les téléphones sachent quel événement est actif). Mais cette lecture
-- portait sur TOUTES les colonnes, y compris code_acces. Avec la clé publique —
-- que l'application envoie à chaque navigateur — n'importe qui pouvait donc lire
-- le code de l'événement actif, puis créer ou annuler des ventes.
--
-- La correction : le droit de lecture public est restreint aux colonnes
-- nécessaires. code_acces n'est plus lisible que côté serveur (clé service_role),
-- qui est le seul à en avoir besoin pour vérifier un code.
--
-- Aucune donnée n'est modifiée ni supprimée. Aucune fonction n'est touchée.
--
-- ORDRE IMPORTANT : à exécuter APRÈS la mise en ligne du code qui l'accompagne.
-- Avant, les pages Admin → Événements et Admin → Export liraient encore toute la
-- ligne depuis le navigateur et tomberaient en erreur.
--
-- À coller dans Supabase > SQL Editor et exécuter une fois, EN ENTIER.
-- ============================================================================

begin;

-- Supabase accorde par défaut la lecture de toutes les colonnes aux rôles anon
-- et authenticated. On retire ce droit global, puis on le redonne colonne par
-- colonne, sans code_acces.
revoke select on public.events from anon, authenticated;
grant select (id, nom, is_active, is_test, created_at) on public.events to anon, authenticated;

-- Garde-fou : si le code reste lisible, ou si une colonne utile ne l'est plus,
-- tout est annulé et la base reste dans son état d'avant.
do $$
begin
  if has_column_privilege('anon', 'public.events', 'code_acces', 'SELECT') then
    raise exception 'code_acces toujours lisible par anon — migration annulée, rien n''a été modifié';
  end if;
  if not (has_column_privilege('anon', 'public.events', 'id', 'SELECT')
      and has_column_privilege('anon', 'public.events', 'nom', 'SELECT')
      and has_column_privilege('anon', 'public.events', 'is_active', 'SELECT')
      and has_column_privilege('anon', 'public.events', 'created_at', 'SELECT')) then
    raise exception 'colonnes publiques nécessaires non lisibles — migration annulée, rien n''a été modifié';
  end if;
end $$;

commit;
