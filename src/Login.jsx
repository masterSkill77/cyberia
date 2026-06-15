import { useState } from 'react';

// Code d'accès partagé. Défini via VITE_APP_CODE ; fallback 'cyberia' si non configuré.
const CODE_ATTENDU = import.meta.env.VITE_APP_CODE || 'cyberia';

export default function Login({ onSuccess }) {
  const [code, setCode] = useState('');
  const [erreur, setErreur] = useState(false);

  function soumettre(e) {
    e.preventDefault();
    if (code === CODE_ATTENDU) {
      onSuccess();
    } else {
      setErreur(true);
      setCode('');
    }
  }

  return (
    <div className="login-ecran">
      <form className="login-carte" onSubmit={soumettre}>
        <div className="login-brand">
          <span className="logo">◆</span> CYBERIA
        </div>
        <p className="login-sub">Console de gestion · accès réservé</p>

        <label className="login-label">Code d'accès</label>
        <input
          className={`login-input ${erreur ? 'err' : ''}`}
          type="password"
          inputMode="text"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          autoFocus
          value={code}
          onChange={(e) => { setCode(e.target.value); setErreur(false); }}
          placeholder="••••••"
        />
        {erreur && <div className="login-err">Code incorrect.</div>}

        <button className="login-btn" type="submit">Entrer</button>
      </form>
    </div>
  );
}
