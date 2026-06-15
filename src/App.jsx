import { useState } from 'react';
import Login from './Login.jsx';
import CyberConsole from './CyberConsole.jsx';

const CLE_AUTH = 'cyberia_auth';

export default function App() {
  // Persiste l'accès : un refresh ne redemande pas le code.
  const [authed, setAuthed] = useState(() => localStorage.getItem(CLE_AUTH) === '1');

  function connecter() {
    localStorage.setItem(CLE_AUTH, '1');
    setAuthed(true);
  }

  function deconnecter() {
    localStorage.removeItem(CLE_AUTH);
    setAuthed(false);
  }

  if (!authed) return <Login onSuccess={connecter} />;
  return <CyberConsole onLogout={deconnecter} />;
}
