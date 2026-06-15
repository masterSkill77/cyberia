# Brief Claude Code — Synchro temps réel Supabase (CyberConsole)

## Objectif
Remplacer la persistance `localStorage` de `CyberConsole.jsx` par une base **Supabase** synchronisée en temps réel, pour que le **téléphone et le PC du gestionnaire** voient et pilotent les mêmes sessions en direct. Outil mono-gestionnaire, faible concurrence.

## État actuel (à ne pas casser)
- Appli React 100 % client. Les minuteurs sont calculés depuis des **timestamps absolus** (`debutAt`, `finAt`), jamais depuis un compteur stocké.
- Persistance actuelle : `chargerSessions` / `sauverSessions` (localStorage) + un compteur de tickets local avec reset quotidien.
- « Fermer » supprime la session du tableau (pas d'historique pour l'instant).

## Principe directeur (important)
On **ne synchronise pas une horloge qui tourne**, seulement les **enregistrements** (les timestamps). Chaque appareil garde son propre ticker local (`setInterval` 1 s) et recalcule le temps restant à partir du `finAt` partagé. Donc toute la logique de minuteur, les cartes, `formatTemps`, `statutDe`, l'effet de notification **restent inchangés**. On ne touche qu'à la couche persistance + l'attribution du ticket.

---

## Étape 1 — Schéma SQL (SQL Editor Supabase)

```sql
-- Sessions ouvertes (une ligne = un poste en cours ; "Fermer" = DELETE)
create table public.sessions (
  id             text primary key,           -- id généré côté client
  ticket         int  not null,
  poste          text not null,
  client         text default '',
  duree_minutes  int  not null,
  debut_at       timestamptz not null,
  fin_at         timestamptz not null,
  rappel_notifie boolean not null default false,
  expire_notifie boolean not null default false,
  created_at     timestamptz not null default now()
);

-- Compteur de tickets, une ligne par jour
create table public.ticket_counter (
  day date primary key,
  n   int  not null default 0
);

-- Prochain ticket, atomique et race-safe (reset chaque jour)
-- ⚠️ Fuseau = jour LOCAL du cybercafé. Cameroun = 'Africa/Douala' (UTC+1).
create or replace function public.next_ticket()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  today date := (now() at time zone 'Africa/Douala')::date;
  v int;
begin
  insert into public.ticket_counter (day, n)
  values (today, 1)
  on conflict (day) do update set n = ticket_counter.n + 1
  returning n into v;
  return v;
end;
$$;

grant execute on function public.next_ticket() to anon;
```

## Étape 2 — Activer le temps réel sur la table
```sql
alter publication supabase_realtime add table public.sessions;
```
(ou via Dashboard → Database → Replication → activer `sessions`.)

## Étape 3 — RLS (à décider)
Pour un MVP interne, politique permissive :
```sql
alter table public.sessions enable row level security;
create policy "anon all sessions" on public.sessions
  for all to anon using (true) with check (true);
```
⚠️ **Avertissement sécurité** : la clé `anon` est embarquée dans le client (publique). Avec cette politique, quiconque connaît l'URL + la clé anon peut lire/écrire. Acceptable pour un outil interne peu exposé ; **avant une vraie ouverture**, ajouter Supabase Auth (un compte gestionnaire unique) et restreindre la politique à `authenticated`.

---

## Étape 4 — Client Supabase
```bash
npm i @supabase/supabase-js
```
`.env` (et variables d'env Vercel) :
```
VITE_SUPABASE_URL=...
VITE_SUPABASE_ANON_KEY=...
VITE_NOTIF_DEVICE=true   # "true" UNIQUEMENT sur le PC réception, "false" sur le téléphone
```
`src/supabaseClient.js` :
```js
import { createClient } from '@supabase/supabase-js';
export const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY
);
```

## Étape 5 — Remplacer la persistance dans `CyberConsole.jsx`

**Mappers** snake_case (DB) ↔ camelCase (app) :
```js
const fromRow = (r) => ({
  id: r.id, ticket: r.ticket, poste: r.poste, client: r.client || '',
  dureeMinutes: r.duree_minutes, debutAt: r.debut_at, finAt: r.fin_at,
  rappelNotifie: r.rappel_notifie, expireNotifie: r.expire_notifie,
  statut: 'ouverte',
});
const toRow = (s) => ({
  id: s.id, ticket: s.ticket, poste: s.poste, client: s.client,
  duree_minutes: s.dureeMinutes, debut_at: s.debutAt, fin_at: s.finAt,
  rappel_notifie: s.rappelNotifie, expire_notifie: s.expireNotifie,
});
```

**Supprimer** : `chargerSessions`, `sauverSessions`, `chargerCompteur`, `sauverCompteur`, l'état `compteur`, et les `useEffect` qui écrivaient dans localStorage. Le `useState(sessions)` part de `[]`.

**Chargement initial + abonnement temps réel** (un `useEffect` au montage) :
```js
useEffect(() => {
  let actif = true;
  (async () => {
    const { data } = await supabase.from('sessions')
      .select('*').order('created_at', { ascending: false });
    if (actif && data) setSessions(data.map(fromRow));
  })();

  const channel = supabase.channel('sessions-rt')
    .on('postgres_changes',
      { event: '*', schema: 'public', table: 'sessions' },
      (payload) => {
        setSessions((prev) => {
          if (payload.eventType === 'DELETE')
            return prev.filter((s) => s.id !== payload.old.id);
          const row = fromRow(payload.new);
          const i = prev.findIndex((s) => s.id === row.id);
          if (i === -1) return [row, ...prev];
          const copy = [...prev]; copy[i] = row; return copy;
        });
      })
    .subscribe();

  return () => { actif = false; supabase.removeChannel(channel); };
}, []);
```

**`demarrer`** : récupérer le ticket via RPC, puis insérer (l'UI se met à jour via l'abonnement, ou en optimiste) :
```js
const { data: ticket, error } = await supabase.rpc('next_ticket');
if (error) { console.error(error); return; }
const nouvelle = { /* ...comme aujourd'hui... */ ticket };
await supabase.from('sessions').insert(toRow(nouvelle));
// retirer setCompteur(...) et l'ancien calcul de n local
```

**`prolonger`** :
```js
await supabase.from('sessions').update({
  fin_at: new Date(Math.max(new Date(finActuel).getTime(), Date.now()) + minutes*60000).toISOString(),
  duree_minutes: dureeMinutes + minutes,
  rappel_notifie: false, expire_notifie: false,
}).eq('id', id);
```

**`fermer`** :
```js
await supabase.from('sessions').delete().eq('id', id);
```

L'effet de notification qui passe `rappelNotifie`/`expireNotifie` à `true` doit aussi **écrire la mise à jour en base** (`update ... .eq('id', s.id)`), pas seulement en local, pour que l'autre appareil sache que c'est déjà notifié.

## Étape 6 — Notifications mono-appareil
Pour éviter que les deux appareils sonnent, encadrer l'appel à `notifier(...)` :
```js
const NOTIF_ICI = import.meta.env.VITE_NOTIF_DEVICE === 'true';
// dans l'effet de seuils : if (NOTIF_ICI) notifier(...)
```
Seul le PC réception (`VITE_NOTIF_DEVICE=true`) bipe ; le téléphone affiche juste les minuteurs.

---

## À NE PAS toucher
- La logique de ticker (`setInterval` 1 s) et tout calcul `finAt - now`.
- `formatTemps`, `statutDe`, le rendu des cartes, la barre de progression, les presets, le champ minutes de prolongation.
- Le design / le CSS.

## Critères d'acceptation
1. Ouvrir l'appli sur PC + téléphone : créer une session sur l'un l'affiche sur l'autre en < 2 s.
2. Prolonger / fermer sur un appareil se reflète sur l'autre.
3. Le numéro de ticket est unique et croissant même si deux sessions sont créées quasi simultanément depuis les deux appareils.
4. Le ticket repart à `#001` au changement de jour (heure de Douala).
5. Un refresh recharge l'état depuis Supabase (plus de dépendance à localStorage).
6. Seul l'appareil `VITE_NOTIF_DEVICE=true` émet le son/la notif.
