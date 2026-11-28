'use client';

import React, { FormEvent, Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Lock, ArrowRight, AlertCircle, Sparkles, Mail, User, ShieldCheck } from 'lucide-react';

function sanitizeNextPath(rawNext: string | null): string {
  if (!rawNext || !rawNext.startsWith('/') || rawNext.startsWith('//')) {
    return '/';
  }
  return rawNext;
}

function clearLocalWorkoutDrafts() {
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('workout-draft')) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => localStorage.removeItem(k));
  } catch {
    // ignore storage failures
  }
}

function LoginForm() {
  const searchParams = useSearchParams();
  const [checkingBootstrap, setCheckingBootstrap] = useState(true);
  const [needsOwnerSetup, setNeedsOwnerSetup] = useState(false);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [serverPassword, setServerPassword] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/auth/bootstrap-status')
      .then((res) => res.json())
      .then((data) => {
        if (active && typeof data?.needsOwnerSetup === 'boolean') {
          setNeedsOwnerSetup(data.needsOwnerSetup);
        }
      })
      .catch(() => {
        // Fallback to standard login if status check fails
      })
      .finally(() => {
        if (active) setCheckingBootstrap(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!email.trim() || !password || isSubmitting) return;
    if (needsOwnerSetup && !serverPassword) return;

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const endpoint = needsOwnerSetup ? '/api/auth/setup-owner' : '/api/auth/login';
      const payload = needsOwnerSetup
        ? { name: name.trim(), email: email.trim(), password, serverPassword }
        : { email: email.trim(), password };

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setErrorMessage(data.error || 'Falha ao autenticar. Verifique seus dados.');
        return;
      }

      clearLocalWorkoutDrafts();
      const nextPath = sanitizeNextPath(searchParams.get('next'));
      window.location.assign(nextPath);
    } catch {
      setErrorMessage('Erro de conexão com o servidor. Tente novamente.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md glass-card p-6 sm:p-8 space-y-6 border border-slate-800/90 shadow-2xl">
        <div className="space-y-2 text-center">
          <div className="mx-auto w-12 h-12 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
            {needsOwnerSetup ? <ShieldCheck className="w-6 h-6" /> : <Lock className="w-6 h-6" />}
          </div>
          <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-indigo-400">
            <Sparkles className="w-3.5 h-3.5" />
            <span>Multi-Sport AI</span>
          </div>
          <h1 className="text-2xl font-extrabold text-slate-100 tracking-tight">
            {needsOwnerSetup
              ? 'Configurar Conta Principal'
              : 'Personal Trainer — Acesso'}
          </h1>
          <p className="text-xs text-slate-400 leading-relaxed">
            {needsOwnerSetup
              ? 'Primeiro acesso multi-usuário: crie sua conta principal para migrar automaticamente todo o seu histórico atual para um perfil exclusivo.'
              : 'Informe seu e-mail e senha para acessar seus treinos, calendário e biometria.'}
          </p>
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="flex items-start gap-2.5 p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}

        {checkingBootstrap ? (
          <div className="space-y-3 animate-pulse">
            <div className="h-11 rounded-xl bg-slate-900 border border-slate-800" />
            <div className="h-11 rounded-xl bg-slate-900 border border-slate-800" />
            <div className="h-11 rounded-xl bg-indigo-950/40 border border-indigo-900/40" />
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {needsOwnerSetup && (
              <div className="space-y-1.5">
                <label htmlFor="owner-name" className="block text-xs font-semibold text-slate-300">
                  Seu Nome
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5 pointer-events-none" />
                  <input
                    id="owner-name"
                    type="text"
                    autoComplete="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Ex: Gabriel"
                    className="w-full rounded-xl bg-slate-900 border border-slate-700 focus:border-indigo-500 pl-10 pr-4 py-3 text-sm text-slate-100 placeholder:text-slate-500 outline-none transition"
                  />
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="access-email" className="block text-xs font-semibold text-slate-300">
                E-mail
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5 pointer-events-none" />
                <input
                  id="access-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="seu@email.com"
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 focus:border-indigo-500 pl-10 pr-4 py-3 text-sm text-slate-100 placeholder:text-slate-500 outline-none transition"
                />
              </div>
              {needsOwnerSetup && (
                <p className="text-[11px] text-emerald-400/90">
                  Use o mesmo e-mail no Meu Rastreador Metabólico para parear sua dieta automaticamente.
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="access-password" className="block text-xs font-semibold text-slate-300">
                {needsOwnerSetup ? 'Nova Senha Pessoal (mín. 8 caracteres)' : 'Senha'}
              </label>
              <input
                id="access-password"
                type="password"
                autoComplete={needsOwnerSetup ? 'new-password' : 'current-password'}
                required
                minLength={needsOwnerSetup ? 8 : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Digite sua senha"
                className="w-full rounded-xl bg-slate-900 border border-slate-700 focus:border-indigo-500 px-4 py-3 text-sm text-slate-100 placeholder:text-slate-500 outline-none transition"
              />
            </div>

            {needsOwnerSetup && (
              <div className="space-y-1.5 pt-1 border-t border-slate-800/80">
                <label htmlFor="server-password" className="block text-xs font-semibold text-amber-300">
                  Senha Atual do Servidor (APP_PASSWORD)
                </label>
                <input
                  id="server-password"
                  type="password"
                  required
                  value={serverPassword}
                  onChange={(e) => setServerPassword(e.target.value)}
                  placeholder="Confirme a senha mestre do servidor"
                  className="w-full rounded-xl bg-slate-900 border border-amber-500/40 focus:border-amber-400 px-4 py-3 text-sm text-slate-100 placeholder:text-slate-500 outline-none transition"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={
                isSubmitting ||
                !email.trim() ||
                !password ||
                (needsOwnerSetup && !serverPassword)
              }
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-500 to-indigo-600 hover:from-indigo-600 hover:to-indigo-700 text-white font-bold text-sm py-3 px-4 shadow-lg shadow-indigo-500/20 transition disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <span>
                {isSubmitting
                  ? 'Processando...'
                  : needsOwnerSetup
                    ? 'Migrar Dados & Criar Conta'
                    : 'Entrar no Painel'}
              </span>
              {!isSubmitting && <ArrowRight className="w-4 h-4" />}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
          <div className="w-full max-w-md glass-card p-8 h-64 animate-pulse" />
        </div>
      }
    >
      <LoginForm />
    </Suspense>
  );
}
