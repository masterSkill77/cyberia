import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from './supabaseClient';

// ── Config ──────────────────────────────────────────────────────
const PRESETS = [30, 60, 120, 180]; // minutes
const SEUIL_RAPPEL_MS = 5 * 60 * 1000; // alerte "bientôt fini" à 5 min de la fin

// Seul l'appareil avec VITE_NOTIF_DEVICE=true émet le son / la notif.
const NOTIF_ICI = import.meta.env.VITE_NOTIF_DEVICE === 'true';

// ── Mappers snake_case (DB) ↔ camelCase (app) ───────────────────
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

// ── Helpers minuteur (timestamps absolus, jamais de compteur stocké) ──
const restantMs = (finAt, now) => new Date(finAt).getTime() - now;

function formatTemps(ms) {
  const negatif = ms < 0;
  const total = Math.floor(Math.abs(ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const corps = h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
  return (negatif ? '-' : '') + corps;
}

function statutDe(finAt, now) {
  const r = restantMs(finAt, now);
  if (r <= 0) return 'expire';
  if (r <= SEUIL_RAPPEL_MS) return 'bientot';
  return 'ouverte';
}

const fmtTicket = (n) => `#${String(n).padStart(3, '0')}`;

// ── Notification (son + Web Notification) ───────────────────────
function bip() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.6);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.6);
    o.onended = () => ctx.close();
  } catch { /* audio indisponible : on ignore */ }
}

function notifier(titre, corps) {
  bip();
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(titre, { body: corps });
    }
  } catch { /* notif indisponible */ }
}

// ── Composant ───────────────────────────────────────────────────
export default function CyberConsole({ onLogout }) {
  const [sessions, setSessions] = useState([]);
  const [now, setNow] = useState(Date.now());
  const [pret, setPret] = useState(false);

  // Formulaire d'ouverture
  const [poste, setPoste] = useState('');
  const [client, setClient] = useState('');
  const [duree, setDuree] = useState(60);

  // Minutes de prolongation par session (champ local)
  const [prolongMin, setProlongMin] = useState({});

  // Garde anti double-notif : ids déjà traités dans cette frame
  const notifGuard = useRef(new Set());

  // ── Chargement initial + abonnement temps réel ────────────────
  useEffect(() => {
    let actif = true;
    (async () => {
      const { data } = await supabase
        .from('sessions')
        .select('*')
        .order('created_at', { ascending: false });
      if (actif && data) setSessions(data.map(fromRow));
      if (actif) setPret(true);
    })();

    const channel = supabase
      .channel('sessions-rt')
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'sessions' },
        (payload) => {
          setSessions((prev) => {
            if (payload.eventType === 'DELETE')
              return prev.filter((s) => s.id !== payload.old.id);
            const row = fromRow(payload.new);
            const i = prev.findIndex((s) => s.id === row.id);
            if (i === -1) return [row, ...prev];
            const copy = [...prev];
            copy[i] = row;
            return copy;
          });
        })
      .subscribe();

    return () => { actif = false; supabase.removeChannel(channel); };
  }, []);

  // ── Ticker local 1 s (ne synchronise rien : recalcule depuis finAt) ──
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // ── Demande de permission notif (PC réception uniquement) ─────
  useEffect(() => {
    if (NOTIF_ICI && 'Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  }, []);

  // ── Effet de seuils : marque rappel/expire en BASE + notifie ──
  useEffect(() => {
    for (const s of sessions) {
      const r = restantMs(s.finAt, now);

      if (!s.expireNotifie && r <= 0) {
        if (notifGuard.current.has(`${s.id}:exp`)) continue;
        notifGuard.current.add(`${s.id}:exp`);
        supabase.from('sessions')
          .update({ expire_notifie: true, rappel_notifie: true })
          .eq('id', s.id);
        if (NOTIF_ICI) notifier('⏱️ Temps écoulé', `${fmtTicket(s.ticket)} · ${s.poste}`);
      } else if (!s.rappelNotifie && r > 0 && r <= SEUIL_RAPPEL_MS) {
        if (notifGuard.current.has(`${s.id}:rap`)) continue;
        notifGuard.current.add(`${s.id}:rap`);
        supabase.from('sessions')
          .update({ rappel_notifie: true })
          .eq('id', s.id);
        if (NOTIF_ICI) notifier('🔔 Bientôt fini', `${fmtTicket(s.ticket)} · ${s.poste} · ~5 min`);
      }
    }
  }, [sessions, now]);

  // ── Postes occupés (pour griser le select) ────────────────────
  const postesOccupes = useMemo(
    () => new Set(sessions.map((s) => s.poste)),
    [sessions]
  );

  // ── Actions ───────────────────────────────────────────────────
  async function demarrer(e) {
    e?.preventDefault();
    const nomPoste = poste.trim();
    if (!nomPoste || postesOccupes.has(nomPoste)) return;

    const { data: ticket, error } = await supabase.rpc('next_ticket');
    if (error) { console.error(error); return; }

    const debut = Date.now();
    const nouvelle = {
      id: (crypto?.randomUUID?.() ?? `${debut}-${Math.floor(Math.random() * 1e6)}`),
      ticket,
      poste: nomPoste,
      client: client.trim(),
      dureeMinutes: duree,
      debutAt: new Date(debut).toISOString(),
      finAt: new Date(debut + duree * 60000).toISOString(),
      rappelNotifie: false,
      expireNotifie: false,
    };

    // Optimiste : l'abonnement réconciliera (insert idempotent par id).
    setSessions((prev) => [{ ...nouvelle, statut: 'ouverte' }, ...prev]);
    setClient('');
    setPoste('');

    const { error: insErr } = await supabase.from('sessions').insert(toRow(nouvelle));
    if (insErr) {
      console.error(insErr);
      setSessions((prev) => prev.filter((s) => s.id !== nouvelle.id));
    }
  }

  async function prolonger(s, minutes) {
    if (!minutes || minutes <= 0) return;
    const base = Math.max(new Date(s.finAt).getTime(), Date.now());
    const finAt = new Date(base + minutes * 60000).toISOString();
    notifGuard.current.delete(`${s.id}:rap`);
    notifGuard.current.delete(`${s.id}:exp`);
    await supabase.from('sessions').update({
      fin_at: finAt,
      duree_minutes: s.dureeMinutes + minutes,
      rappel_notifie: false,
      expire_notifie: false,
    }).eq('id', s.id);
    setProlongMin((p) => ({ ...p, [s.id]: '' }));
  }

  async function fermer(s) {
    setSessions((prev) => prev.filter((x) => x.id !== s.id)); // optimiste
    await supabase.from('sessions').delete().eq('id', s.id);
  }

  // Tri d'affichage : les plus urgents en haut.
  const triees = useMemo(
    () => [...sessions].sort((a, b) =>
      new Date(a.finAt).getTime() - new Date(b.finAt).getTime()),
    [sessions]
  );

  // ── Rendu ─────────────────────────────────────────────────────
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">◆</span> CYBERIA
          <span className="sub">console de gestion</span>
        </div>
        <div className="meta">
          <span className={`pill ${NOTIF_ICI ? 'on' : 'off'}`}>
            {NOTIF_ICI ? '🔔 notif active' : '🔕 muet'}
          </span>
          <span className="pill">{sessions.length} poste{sessions.length > 1 ? 's' : ''}</span>
          {onLogout && (
            <button className="pill btn-quitter" onClick={onLogout}>Quitter</button>
          )}
        </div>
      </header>

      <form className="ouvrir" onSubmit={demarrer}>
        <div className="champ">
          <label>Poste</label>
          <input
            value={poste}
            onChange={(e) => setPoste(e.target.value)}
            placeholder="ex. PC-01"
            list="postes-ouverts"
          />
          <datalist id="postes-ouverts">
            {[...postesOccupes].map((p) => <option key={p} value={p} />)}
          </datalist>
          {postesOccupes.has(poste.trim()) && (
            <span className="hint-occupe">⚠ poste déjà ouvert</span>
          )}
        </div>

        <div className="champ grow">
          <label>Client (optionnel)</label>
          <input
            value={client}
            onChange={(e) => setClient(e.target.value)}
            placeholder="Nom / repère"
          />
        </div>

        <div className="champ">
          <label>Durée</label>
          <div className="presets">
            {PRESETS.map((m) => (
              <button
                type="button"
                key={m}
                className={`preset ${duree === m ? 'actif' : ''}`}
                onClick={() => setDuree(m)}
              >
                {m >= 60 ? `${m / 60}h` : `${m}m`}
              </button>
            ))}
          </div>
        </div>

        <button
          className="demarrer"
          type="submit"
          disabled={!poste.trim() || postesOccupes.has(poste.trim())}
        >
          Démarrer
        </button>
      </form>

      <main className="grille">
        {!pret && <div className="vide">Connexion…</div>}
        {pret && triees.length === 0 && (
          <div className="vide">Aucun poste en cours. Démarrez une session ci-dessus.</div>
        )}

        {triees.map((s) => {
          const r = restantMs(s.finAt, now);
          const statut = statutDe(s.finAt, now);
          const total = s.dureeMinutes * 60000;
          const ecoule = Math.min(Math.max(total - r, 0), total);
          const pct = total > 0 ? Math.min(100, (ecoule / total) * 100) : 100;
          const minProlong = prolongMin[s.id] ?? '';

          return (
            <article key={s.id} className={`carte ${statut}`}>
              <div className="carte-tete">
                <span className="ticket">{fmtTicket(s.ticket)}</span>
                <span className="poste">{s.poste}</span>
                {s.client && <span className="client">{s.client}</span>}
              </div>

              <div className={`chrono ${statut}`}>{formatTemps(r)}</div>

              <div className="barre">
                <div className={`barre-fill ${statut}`} style={{ width: `${pct}%` }} />
              </div>

              <div className="carte-pied">
                <div className="prolong">
                  {[15, 30, 60].map((m) => (
                    <button key={m} className="mini" onClick={() => prolonger(s, m)}>
                      +{m}
                    </button>
                  ))}
                  <input
                    className="prolong-input"
                    type="number"
                    min="1"
                    inputMode="numeric"
                    placeholder="min"
                    value={minProlong}
                    onChange={(e) =>
                      setProlongMin((p) => ({ ...p, [s.id]: e.target.value }))}
                  />
                  <button
                    className="mini"
                    onClick={() => prolonger(s, parseInt(minProlong, 10))}
                  >
                    OK
                  </button>
                </div>
                <button className="fermer" onClick={() => fermer(s)}>Fermer</button>
              </div>
            </article>
          );
        })}
      </main>
    </div>
  );
}
