-- ============================================================================
-- Répare la clôture des journées et des événements.
--
-- Le défaut : « function digest(text, unknown) does not exist ». close_day et
-- close_event calculaient l'empreinte avec digest(), que Supabase range dans le
-- schéma « extensions ». Depuis que migration_durcissement_fonctions.sql a limité
-- leur search_path à public, elles ne la trouvaient plus : AUCUNE clôture ne
-- pouvait aboutir.
--
-- La correction : sha256(), intégrée à Postgres. Même empreinte, sans dépendance.
-- Signatures inchangées, aucune donnée modifiée ni supprimée.
--
-- À coller dans Supabase > SQL Editor et exécuter une fois, EN ENTIER.
-- ============================================================================

begin;

create or replace function public.close_day(p_event_id uuid, p_vente_date date, p_by text)
returns public.clotures
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_nb_tickets integer;
  v_total numeric(10,2);
  v_hash text;
  v_row public.clotures;
begin
  select count(*), coalesce(sum(total_ttc) filter (where statut = 'VALIDE'), 0)
    into v_nb_tickets, v_total
    from public.tickets
    where event_id = p_event_id and vente_date = p_vente_date;

  if v_nb_tickets = 0 then
    raise exception 'Aucun ticket pour le %, rien à clôturer', p_vente_date;
  end if;

  select encode(
      sha256(convert_to(string_agg(numero || ':' || total_ttc || ':' || statut, ',' order by numero), 'UTF8')),
      'hex'
    )
    into v_hash
    from public.tickets
    where event_id = p_event_id and vente_date = p_vente_date;

  insert into public.clotures (event_id, type, periode, nb_tickets, total_ttc, hash, closed_by)
  values (p_event_id, 'jour', p_vente_date, v_nb_tickets, v_total, v_hash, p_by)
  returning * into v_row;

  return v_row;
end;
$$;

create or replace function public.close_event(p_event_id uuid, p_by text)
returns public.clotures
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_open_days integer;
  v_nb_tickets integer;
  v_total numeric(10,2);
  v_hash text;
  v_row public.clotures;
begin
  select count(distinct t.vente_date) into v_open_days
    from public.tickets t
    where t.event_id = p_event_id
      and not exists (
        select 1 from public.clotures c
        where c.event_id = t.event_id and c.type = 'jour' and c.periode = t.vente_date
      );

  if v_open_days > 0 then
    raise exception '% jour(s) de vente pas encore clôturé(s) — clôture-les d''abord', v_open_days;
  end if;

  select count(*), coalesce(sum(total_ttc) filter (where statut = 'VALIDE'), 0)
    into v_nb_tickets, v_total
    from public.tickets
    where event_id = p_event_id;

  if v_nb_tickets = 0 then
    raise exception 'Aucun ticket pour cet événement, rien à clôturer';
  end if;

  select encode(
      sha256(convert_to(string_agg(numero || ':' || total_ttc || ':' || statut, ',' order by vente_date, numero), 'UTF8')),
      'hex'
    )
    into v_hash
    from public.tickets
    where event_id = p_event_id;

  insert into public.clotures (event_id, type, periode, nb_tickets, total_ttc, hash, closed_by)
  values (p_event_id, 'evenement', null, v_nb_tickets, v_total, v_hash, p_by)
  returning * into v_row;

  return v_row;
end;
$$;

-- Essai réel sur un événement fictif, entièrement annulé ensuite (l'exception
-- finale défait tout ce qui a été écrit dans ce bloc). Si la clôture échoue, la
-- migration entière est annulée.
do $$
declare
  v_event uuid;
  v_jour public.clotures;
  v_evt public.clotures;
begin
  begin
    insert into public.events (nom) values ('Essai de clôture (annulé)') returning id into v_event;
    insert into public.tickets (event_id, numero, vente_date, vendeur, mode_paiement, total_ttc)
      values (v_event, 1, date '2000-01-01', 'Essai', 'CB', 10);
    v_jour := public.close_day(v_event, date '2000-01-01', 'Essai');
    v_evt := public.close_event(v_event, 'Essai');
    if length(v_jour.hash) <> 64 or length(v_evt.hash) <> 64 then
      raise exception 'empreinte invalide — migration annulée';
    end if;
    raise exception using errcode = 'ZZ001', message = 'essai réussi';
  exception when sqlstate 'ZZ001' then
    null; -- essai concluant : tout ce qu'il a écrit vient d'être défait
  end;

  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname in ('close_day', 'close_event')) <> 2 then
    raise exception 'fonctions de clôture en double — migration annulée, rien n''a été modifié';
  end if;
end $$;

commit;

-- Résultat affiché. La 2e colonne contrôle migration_cloture_evenement.sql.
select
  'OK' as cloture,
  case when (
    select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('create_ticket', 'cancel_ticket')
       and p.prosrc like '%Événement déjà clôturé%'
  ) = 2 then 'OK' else 'MANQUANT : exécuter migration_cloture_evenement.sql' end as verrou_apres_cloture;
