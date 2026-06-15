# Cyberia — Console

Console de gestion de cybercafé, synchronisée en **temps réel** via Supabase :
le PC réception et le téléphone du gestionnaire voient et pilotent les mêmes sessions.

Principe : on ne synchronise pas une horloge qui tourne, seulement les **timestamps**
(`debutAt` / `finAt`). Chaque appareil a son propre ticker 1 s et recalcule le temps
restant localement. Voir [`BRIEF.md`](./BRIEF.md) pour le détail.

## Démarrage

1. **Créer le projet Supabase**, puis coller [`supabase/schema.sql`](./supabase/schema.sql)
   dans le SQL Editor (tables, RPC `next_ticket`, temps réel, RLS).
2. **Configurer l'environnement** :
   ```bash
   cp .env.example .env
   ```
   Renseigner `VITE_SUPABASE_URL` et `VITE_SUPABASE_ANON_KEY` (Settings → API).
   Mettre `VITE_NOTIF_DEVICE=true` **uniquement** sur le PC réception (qui doit biper),
   `false` sur le téléphone.
3. **Lancer** :
   ```bash
   npm install
   npm run dev
   ```

## Build / déploiement

```bash
npm run build      # → dist/
```
Sur Vercel : définir `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_NOTIF_DEVICE`
dans les variables d'environnement du projet.

## Fonctionnement

- **Démarrer** : numéro de ticket attribué côté serveur via la RPC `next_ticket`
  (atomique, race-safe, reset quotidien à l'heure de Douala), puis insertion.
- **Prolonger** : `+15 / +30 / +60` ou minutes libres ; recalcule `finAt`.
- **Fermer** : supprime la ligne (pas d'historique pour l'instant).
- **Notifications** : seul l'appareil `VITE_NOTIF_DEVICE=true` sonne. Les drapeaux
  `rappel_notifie` / `expire_notifie` sont écrits en base pour ne pas notifier deux fois.

## Sécurité

⚠️ La clé `anon` est publique (embarquée dans le client) et la politique RLS du MVP est
permissive : toute personne connaissant l'URL + la clé peut lire/écrire. Acceptable pour
un outil interne peu exposé. Avant une vraie ouverture : ajouter Supabase Auth (compte
gestionnaire unique) et restreindre la politique à `authenticated`.
