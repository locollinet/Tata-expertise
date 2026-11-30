import React, { useState } from 'react';
import { User } from 'firebase/auth';
import { Mail, Lock, LogIn, RefreshCw, LogOut, ShieldCheck, Loader2 } from 'lucide-react';
import {
  signInWithEmail,
  signInWithGoogle,
  sendCabinetPasswordReset,
  sendCabinetEmailVerification,
  refreshCurrentUser,
  logOut,
} from '../firebase.js';
import { isAuthorizedCabinetEmail } from '../utils/firestoreSync.js';

interface CabinetAuthGateProps {
  authReady: boolean;
  hydrating: boolean;
  user: User | null;
  onUserVerified: (user: User) => void;
}

export const CabinetAuthGate: React.FC<CabinetAuthGateProps> = ({
  authReady,
  hydrating,
  user,
  onUserVerified,
}) => {
  const [loginEmail, setLoginEmail] = useState('valentine.pecheux@vpexpertise.com');
  const [loginPassword, setLoginPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const formatAuthError = (err: any): string => {
    const code = String(err?.code || '');
    if (code.includes('invalid-credential') || code.includes('wrong-password') || code.includes('user-not-found')) {
      return 'Adresse e-mail ou mot de passe incorrect. Vérifiez votre saisie ou cliquez sur « Mot de passe oublié ? ».';
    }
    if (code.includes('too-many-requests')) {
      return 'Trop de tentatives rapprochées. Patientez quelques minutes puis réessayez.';
    }
    if (code.includes('popup-closed-by-user')) {
      return 'La fenêtre de connexion Google a été fermée avant la fin.';
    }
    return err?.message || 'Erreur lors de la connexion.';
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loginEmail.trim() || !loginPassword) return;
    setFeedback(null);
    setBusy(true);
    try {
      await signInWithEmail(loginEmail, loginPassword);
      setLoginPassword('');
    } catch (err: any) {
      setFeedback({ type: 'error', text: formatAuthError(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleLogin = async () => {
    setFeedback(null);
    setBusy(true);
    try {
      await signInWithGoogle();
    } catch (err: any) {
      setFeedback({ type: 'error', text: formatAuthError(err) });
    } finally {
      setBusy(false);
    }
  };

  const handlePasswordReset = async () => {
    if (!loginEmail.trim()) {
      setFeedback({ type: 'error', text: 'Indiquez votre adresse e-mail ci-dessus.' });
      return;
    }
    setFeedback(null);
    setBusy(true);
    try {
      await sendCabinetPasswordReset(loginEmail);
      setFeedback({
        type: 'success',
        text: `Un e-mail vient d’être envoyé à ${loginEmail.trim()} pour choisir votre nouveau mot de passe.`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: formatAuthError(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleSendVerification = async () => {
    setFeedback(null);
    setBusy(true);
    try {
      await sendCabinetEmailVerification();
      setFeedback({
        type: 'success',
        text: `Lien de confirmation envoyé à ${user?.email}. Ouvrez votre boîte mail, cliquez sur le lien, puis revenez cliquer sur « J’ai validé — Ouvrir mes dossiers ».`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: formatAuthError(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleCheckVerification = async () => {
    setFeedback(null);
    setBusy(true);
    try {
      const refreshed = await refreshCurrentUser();
      if (refreshed?.emailVerified) {
        onUserVerified(refreshed);
      } else {
        setFeedback({
          type: 'error',
          text: 'Confirmation pas encore détectée : cliquez d’abord sur le lien reçu dans votre boîte mail.',
        });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', text: formatAuthError(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    setFeedback(null);
    setBusy(true);
    try {
      await logOut();
    } finally {
      setBusy(false);
    }
  };

  // Loading state while Firebase restores saved session or hydrates cabinet dossiers
  if (!authReady || hydrating) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-8 max-w-sm w-full text-center space-y-4">
          <img src="/logo.png" alt="VP Expertise" className="h-14 w-14 object-contain mx-auto rounded-xl" />
          <div>
            <h1 className="text-base font-extrabold text-slate-900 tracking-tight">ROCCO · VP EXPERTISE</h1>
            <p className="text-xs text-slate-500 mt-1">
              {hydrating ? 'Chargement de vos dossiers et factures…' : 'Ouverture de votre espace sécurisé…'}
            </p>
          </div>
          <div className="flex justify-center pt-1">
            <Loader2 className="w-6 h-6 text-[#0f3854] animate-spin" />
          </div>
        </div>
      </div>
    );
  }

  const isAuthorized = user ? isAuthorizedCabinetEmail(user.email) : false;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-4 sm:p-6">
      <div className="bg-white border border-slate-200 rounded-2xl shadow-lg max-w-md w-full p-6 sm:p-8 space-y-6">
        {/* Header / Brand */}
        <div className="text-center space-y-2.5">
          <img src="/logo.png" alt="VP Expertise" className="h-14 w-14 object-contain mx-auto rounded-xl" />
          <div>
            <h1 className="text-lg font-extrabold text-slate-900 tracking-tight">ROCCO · VP EXPERTISE</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Cabinet d’Ingénierie Mécanique &amp; Matériels Ferroviaires
            </p>
          </div>
        </div>

        {/* Case 1: Not signed in yet (first visit on this browser/device) */}
        {!user && (
          <div className="space-y-4">
            <div className="p-3 bg-sky-50 border border-sky-200 rounded-xl flex items-start space-x-2.5 text-xs text-sky-950">
              <ShieldCheck className="w-4 h-4 text-[#0f3854] shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                <strong>Connexion unique :</strong> connectez-vous une seule fois sur cet ordinateur. Vous resterez ensuite connectée automatiquement avec tous vos dossiers à jour en direct.
              </p>
            </div>

            <form onSubmit={handleEmailSubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Adresse e-mail du cabinet</label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    value={loginEmail}
                    onChange={(e) => setLoginEmail(e.target.value)}
                    placeholder="valentine.pecheux@vpexpertise.com"
                    className="w-full pl-9 pr-3 py-2.5 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 focus:outline-none focus:border-[#0f3854]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Mot de passe</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="password"
                    required
                    autoComplete="current-password"
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="Votre mot de passe"
                    className="w-full pl-9 pr-3 py-2.5 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 focus:outline-none focus:border-[#0f3854]"
                  />
                </div>
              </div>

              {feedback && (
                <div
                  className={`p-3 rounded-xl border text-xs leading-relaxed ${
                    feedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-rose-50 border-rose-200 text-rose-900'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                className="w-full inline-flex items-center justify-center space-x-2 bg-[#0f3854] hover:bg-[#16496d] disabled:opacity-60 text-white px-4 py-3 rounded-xl text-sm font-bold shadow-xs transition-colors cursor-pointer"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />}
                <span>{busy ? 'Ouverture de vos dossiers…' : 'Accéder à mes dossiers'}</span>
              </button>

              <div className="text-center pt-0.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handlePasswordReset}
                  className="text-xs text-[#0f3854] hover:underline font-medium cursor-pointer"
                >
                  Première connexion ou mot de passe oublié ?
                </button>
              </div>
            </form>

            <div className="flex items-center gap-2 text-[11px] text-slate-400 pt-1">
              <div className="flex-1 h-px bg-slate-200" />
              <span>ou</span>
              <div className="flex-1 h-px bg-slate-200" />
            </div>

            <button
              type="button"
              onClick={handleGoogleLogin}
              disabled={busy}
              className="w-full inline-flex items-center justify-center space-x-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 px-4 py-2.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5 text-slate-500" />
              <span>Continuer avec Google</span>
            </button>
          </div>
        )}

        {/* Case 2: Signed in with authorized email, waiting for one-time email verification */}
        {user && isAuthorized && !user.emailVerified && (
          <div className="space-y-4 text-xs">
            <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl space-y-2 text-amber-950">
              <p className="font-bold text-sm">Dernière petite vérification (une seule fois)</p>
              <p className="leading-relaxed">
                Pour protéger vos dossiers confidentiels, cliquez sur le bouton ci-dessous pour recevoir un lien de confirmation sur <strong>{user.email}</strong>, cliquez sur le lien dans votre boîte mail, puis revenez ici.
              </p>
            </div>

            {feedback && (
              <div
                className={`p-3 rounded-xl border text-xs leading-relaxed ${
                  feedback.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-rose-50 border-rose-200 text-rose-900'
                }`}
              >
                {feedback.text}
              </div>
            )}

            <div className="space-y-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={handleSendVerification}
                className="w-full inline-flex items-center justify-center space-x-2 bg-[#0f3854] hover:bg-[#16496d] disabled:opacity-60 text-white px-4 py-2.5 rounded-xl text-xs font-bold cursor-pointer"
              >
                <Mail className="w-4 h-4" />
                <span>1. Envoyer le lien de confirmation</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleCheckVerification}
                className="w-full inline-flex items-center justify-center space-x-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white px-4 py-2.5 rounded-xl text-xs font-bold cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>2. J’ai validé — Ouvrir mes dossiers</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleSignOut}
                className="w-full text-center text-xs text-slate-500 hover:text-slate-800 py-1 cursor-pointer"
              >
                Changer de compte
              </button>
            </div>
          </div>
        )}

        {/* Case 3: Signed in with an unauthorized account */}
        {user && !isAuthorized && (
          <div className="space-y-4 text-xs">
            <div className="p-4 bg-rose-50 border border-rose-200 rounded-xl space-y-2 text-rose-950">
              <p className="font-bold text-sm">Compte non autorisé</p>
              <p className="leading-relaxed">
                Le compte <strong>{user.email}</strong> n’a pas accès au cabinet VP Expertise. Veuillez vous reconnecter avec <strong>valentine.pecheux@vpexpertise.com</strong>.
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={handleSignOut}
              className="w-full inline-flex items-center justify-center space-x-2 bg-[#0f3854] hover:bg-[#16496d] text-white px-4 py-2.5 rounded-xl text-xs font-bold cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>Se déconnecter et changer de compte</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
