import React, { useState } from 'react';
import { Search, Plus, FolderKanban, ChevronRight, Clock, TrendingUp, Users, Receipt, Paperclip, UserCheck } from 'lucide-react';
import { Mission, parseGuaranteeTypes } from '@shared/types.js';

interface MissionsViewProps {
  missions: Mission[];
  onSelectMission: (mission: Mission) => void;
  onOpenCreateMission: () => void;
  onFlashLogHours?: (mission: Mission, hours: number) => void;
  flashingKey?: string | null;
}

export const MissionsView: React.FC<MissionsViewProps> = ({
  missions,
  onSelectMission,
  onOpenCreateMission,
  onFlashLogHours,
  flashingKey,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [guaranteeFilter, setGuaranteeFilter] = useState<string>('all');
  const [assignedFilter, setAssignedFilter] = useState<'all' | 'Valentine' | 'collab'>('all');
  const [includeClosed, setIncludeClosed] = useState<boolean>(false);
  const [visibleLimit, setVisibleLimit] = useState<number>(60);

  const q = searchTerm.trim().toLowerCase();
  const pieceMatch = q.match(/pi[eè]ce\s*n?[°o]?\s*(\d+)/i);
  const searchedPieceNum = pieceMatch ? Number(pieceMatch[1]) : null;

  const closedCount = missions.filter((m) => m.status === 'cloture').length;
  const activeCount = missions.length - closedCount;
  const countByStatus: Record<string, number> = {
    all: activeCount,
    en_cours: missions.filter((m) => m.status === 'en_cours').length,
    attente_pieces: missions.filter((m) => m.status === 'attente_pieces').length,
    rapport_remis: missions.filter((m) => m.status === 'rapport_remis').length,
    cloture: closedCount,
  };

  const filteredMissions = missions.filter((m: any) => {
    if (!includeClosed && !q && statusFilter !== 'cloture' && m.status === 'cloture') {
      return false;
    }
    const matchesStatus = statusFilter === 'all' || m.status === statusFilter;
    if (!matchesStatus) return false;
    const matchesGuarantee =
      guaranteeFilter === 'all' || parseGuaranteeTypes(m.guarantee_type).includes(guaranteeFilter);
    if (!matchesGuarantee) return false;
    const assigned = (m.assigned_to || 'Valentine').trim();
    const isValentine = assigned.toLowerCase() === 'valentine';
    if (assignedFilter === 'Valentine' && !isValentine) return false;
    if (assignedFilter === 'collab' && isValentine) return false;
    if (!q) return true;

    const advStr = (m.adverse_parties || [])
      .map((p: any) => `${p.party_name || ''} ${p.insurer_name || ''} ${p.expert_firm || ''} ${p.expert_name || ''} ${p.lawyer_name || ''}`)
      .join(' ')
      .toLowerCase();

    const hay = `${m.code} ${m.title} ${m.case_reference} ${m.guarantee_type || ''} ${m.assigned_to || ''} ${m.insurance_client} ${m.client_contact || ''} ${m.insured_party || ''} ${m.insured_contact || ''} ${m.insured_reference || ''} ${m.broker_name || ''} ${m.broker_reference || ''} ${m.third_parties || ''} ${advStr}`.toLowerCase();

    if (hay.includes(q)) return true;
    if (searchedPieceNum !== null) return true; // Let user open dossier or see matched pieces
    return false;
  });

  const formatStake = (amount?: number | null) => {
    if (!amount) return null;
    if (amount >= 1_000_000) {
      return `${(amount / 1_000_000).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} M€`;
    }
    return `${amount.toLocaleString('fr-FR')} €`;
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'en_cours':
        return <span className="bg-sky-50 text-sky-700 border border-sky-200 px-2.5 py-0.5 rounded-full text-xs font-medium">En cours</span>;
      case 'attente_pieces':
        return <span className="bg-amber-50 text-amber-700 border border-amber-200 px-2.5 py-0.5 rounded-full text-xs font-medium">Attente pièces</span>;
      case 'rapport_remis':
        return <span className="bg-purple-50 text-purple-700 border border-purple-200 px-2.5 py-0.5 rounded-full text-xs font-medium">Rapport remis</span>;
      case 'cloture':
        return <span className="bg-slate-100 text-slate-600 border border-slate-200 px-2.5 py-0.5 rounded-full text-xs font-medium">Clôturé</span>;
      default:
        return <span className="bg-slate-50 text-slate-600 px-2 py-0.5 rounded text-xs">{status}</span>;
    }
  };

  return (
    <div className="space-y-5 max-w-7xl mx-auto pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight flex items-center space-x-2">
            <FolderKanban className="w-6 h-6 text-[#0f3854]" />
            <span>Mes Dossiers d'Expertise</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {activeCount} dossiers actifs · {closedCount} clôturés ({missions.length} au total) — Registres d'expertise & synchronisation des 6 volets.
          </p>
        </div>

        <button
          onClick={onOpenCreateMission}
          className="inline-flex items-center space-x-1.5 bg-[#0f3854] hover:bg-[#16496d] text-white px-4 py-2 rounded-lg text-xs font-semibold shadow-2xs transition-colors self-start sm:self-auto cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Ouvrir un nouveau dossier</span>
        </button>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs space-y-3">
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Rechercher par N/Réf. (VP...), Client, Réf. client, Assuré, Confrère (ex: Saretec, Pechereau) ou « Pièce 2 »..."
              className="w-full pl-9 pr-4 py-2 text-xs rounded-lg border border-slate-200 focus:border-[#0f3854] focus:ring-[#0f3854] bg-slate-50/50"
            />
          </div>

          <label className="inline-flex items-center space-x-2 text-xs text-slate-600 cursor-pointer select-none px-2">
            <input
              type="checkbox"
              checked={includeClosed}
              onChange={(e) => setIncludeClosed(e.target.checked)}
              className="rounded border-slate-300 text-[#0f3854] focus:ring-[#0f3854]"
            />
            <span>Inclure les dossiers clos / archivés ({closedCount})</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center space-x-1.5 overflow-x-auto">
            {[
              { id: 'all', label: `Actifs (${countByStatus.all})` },
              { id: 'en_cours', label: `En cours (${countByStatus.en_cours})` },
              { id: 'attente_pieces', label: `Attente pièces (${countByStatus.attente_pieces})` },
              { id: 'rapport_remis', label: `Rapport remis (${countByStatus.rapport_remis})` },
              { id: 'cloture', label: `Clôturés (${countByStatus.cloture})` },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap transition-colors cursor-pointer ${
                  statusFilter === tab.id
                    ? 'bg-[#0f3854] text-white'
                    : 'bg-slate-100 hover:bg-slate-200 text-slate-600'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center space-x-1 overflow-x-auto">
              <span className="text-[11px] font-semibold text-slate-400 mr-1">Suivi :</span>
              {[
                { id: 'all', label: 'Tous' },
                { id: 'Valentine', label: 'Moi (Valentine)' },
                { id: 'collab', label: 'Collaborateur' },
              ].map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setAssignedFilter(a.id as any)}
                  className={`px-2.5 py-1 text-[11px] font-bold rounded-md whitespace-nowrap transition-colors cursor-pointer ${
                    assignedFilter === a.id
                      ? 'bg-indigo-700 text-white'
                      : 'bg-slate-100 hover:bg-slate-200 text-slate-600'
                  }`}
                >
                  {a.label}
                </button>
              ))}
            </div>

            <div className="flex items-center space-x-1 overflow-x-auto">
              <span className="text-[11px] font-semibold text-slate-400 mr-1">Garantie :</span>
              {[
                { id: 'all', label: 'Toutes' },
                { id: 'RC', label: 'RC' },
                { id: 'Dommages', label: 'Dommages' },
                { id: 'TRME', label: 'TRME' },
                { id: 'EAD', label: 'EAD' },
                { id: 'Autre', label: 'Autre' },
              ].map((g) => (
                <button
                  key={g.id}
                  onClick={() => setGuaranteeFilter(g.id)}
                  className={`px-2.5 py-1 text-[11px] font-bold rounded-md whitespace-nowrap transition-colors cursor-pointer ${
                    guaranteeFilter === g.id
                      ? 'bg-cyan-700 text-white'
                      : 'bg-slate-100 hover:bg-slate-200 text-slate-600'
                  }`}
                >
                  {g.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Mission Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filteredMissions.length === 0 ? (
          <div className="col-span-full bg-white p-12 text-center rounded-xl border border-slate-200 text-slate-500">
            <FolderKanban className="w-10 h-10 text-slate-300 mx-auto mb-2" />
            <p className="text-sm font-semibold">Aucun dossier correspondant</p>
            <p className="text-xs text-slate-400 mt-1">Modifiez votre recherche ou cochez « Inclure les dossiers clos ».</p>
          </div>
        ) : (
          filteredMissions.slice(0, visibleLimit).map((mission: any) => {
            const hasBillingMilestone = (mission.total_unbilled_ht || 0) >= (mission.custom_billing_threshold || 3500);
            const stakeFormatted = formatStake(mission.stake_amount);
            const advParties: any[] = Array.isArray(mission.adverse_parties) ? mission.adverse_parties : [];

            return (
              <div
                key={mission.id}
                onClick={() => onSelectMission(mission)}
                className="bg-white p-5 rounded-xl border border-slate-200 hover:border-[#0f3854]/40 hover:shadow-md cursor-pointer transition-all flex flex-col justify-between group"
              >
                <div>
                  {/* Top Bar : N/Réf, Garanties, Suivi, V/Réf, Enjeu, Statut */}
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-bold text-[#0f3854] bg-[#0f3854]/10 px-2.5 py-0.5 rounded">
                        {mission.code}
                      </span>
                      {parseGuaranteeTypes(mission.guarantee_type).map((g) => (
                        <span
                          key={g}
                          className="text-xs font-bold text-cyan-900 bg-cyan-50 border border-cyan-200 px-2 py-0.5 rounded"
                        >
                          {g}
                        </span>
                      ))}
                      {(mission.assigned_to || 'Valentine').toLowerCase() !== 'valentine' && (
                        <span className="inline-flex items-center space-x-1 text-xs font-bold text-indigo-800 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded">
                          <UserCheck className="w-3 h-3" />
                          <span>{mission.assigned_to}</span>
                        </span>
                      )}
                      <span className="text-xs text-slate-500 font-mono bg-slate-100 px-2 py-0.5 rounded">
                        Réf. Cie : {mission.case_reference}
                      </span>
                      {stakeFormatted && (
                        <span className="inline-flex items-center space-x-1 text-xs font-bold text-amber-900 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                          <TrendingUp className="w-3 h-3 text-amber-600" />
                          <span>Quantum : {stakeFormatted}</span>
                        </span>
                      )}
                    </div>
                    {getStatusBadge(mission.status)}
                  </div>

                  {/* Title */}
                  <h3 className="font-bold text-slate-900 text-sm leading-snug group-hover:text-[#0f3854] transition-colors">
                    {mission.title}
                  </h3>

                  {/* Parties Grid : Client, Assuré, Courtier, Confrères */}
                  <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs text-slate-600 pt-3 border-t border-slate-100">
                    <div>
                      <span className="text-slate-400 block text-[10px] uppercase font-semibold">Client (facturé)</span>
                      <span className="font-semibold text-slate-900">{mission.insurance_client}</span>
                    </div>
                    <div>
                      <span className="text-slate-400 block text-[10px] uppercase font-semibold">Assuré</span>
                      <span className="font-medium text-slate-800">{mission.insured_party || '—'}</span>
                    </div>
                    <div>
                      <span className="text-slate-400 block text-[10px] uppercase font-semibold">Courtier</span>
                      <span className="font-medium text-slate-700">{mission.broker_name || '—'}</span>
                    </div>
                  </div>

                  {/* Confrères / Parties adverses */}
                  {advParties.length > 0 && (
                    <div className="mt-2.5 pt-2 border-t border-slate-100 flex items-start space-x-1.5 text-[11px] text-slate-600">
                      <Users className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                      <div className="truncate">
                        <span className="font-semibold text-slate-500">Tiers : </span>
                        {advParties.map((p, idx) => (
                          <span key={p.id || idx}>
                            {idx > 0 && ' · '}
                            <strong className="text-slate-800">{p.party_name}</strong>
                            {p.insurer_name && <span className="text-slate-500"> [{p.insurer_name}]</span>}
                            {(p.expert_firm || p.expert_name) && (
                              <span className="text-[#0f3854]">
                                {' '}({[p.expert_name, p.expert_firm].filter(Boolean).join(' — ')})
                              </span>
                            )}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Card Footer : Dernière facture + En cours à facturer */}
                <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center space-x-1 text-xs font-semibold text-slate-700">
                      <Clock className="w-3.5 h-3.5 text-slate-400" />
                      <span>{(mission.unbilled_hours || 0).toFixed(1).replace('.', ',')} h à facturer</span>
                    </span>
                    {(mission.total_unbilled_ht || 0) > 0 && (
                      <span
                        className={`text-xs px-2 py-0.5 rounded-full font-bold ${
                          hasBillingMilestone ? 'bg-sky-50 text-[#0f3854] border border-sky-200' : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {(mission.total_unbilled_ht || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2 })} € HT
                      </span>
                    )}
                    {mission.last_invoice_date && (
                      <span className="inline-flex items-center space-x-1 text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                        <Receipt className="w-3 h-3 text-emerald-600" />
                        <span>
                          Dernière fact. : {mission.last_invoice_date.split('-').reverse().join('/')}
                        </span>
                      </span>
                    )}
                    {(mission.documents_count || 0) > 0 && (
                      <span className="inline-flex items-center space-x-1 text-[11px] text-slate-500">
                        <Paperclip className="w-3 h-3" />
                        <span>{mission.documents_count} pièce{mission.documents_count > 1 ? 's' : ''}</span>
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {onFlashLogHours && mission.status !== 'cloture' && (
                      <div
                        className="inline-flex items-center gap-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          disabled={flashingKey === `${mission.id}:0.5`}
                          onClick={() => onFlashLogHours(mission, 0.5)}
                          title="Pointer +30 min aujourd'hui sur ce dossier (Étude / Gestion)"
                          className="px-2 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-[#0f3854] hover:text-white hover:border-[#0f3854] text-slate-700 text-[11px] font-bold font-mono tabular-nums transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {flashingKey === `${mission.id}:0.5` ? '…' : '+30m'}
                        </button>
                        <button
                          type="button"
                          disabled={flashingKey === `${mission.id}:1`}
                          onClick={() => onFlashLogHours(mission, 1)}
                          title="Pointer +1 h aujourd'hui sur ce dossier (Étude / Gestion)"
                          className="px-2 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-[#0f3854] hover:text-white hover:border-[#0f3854] text-slate-700 text-[11px] font-bold font-mono tabular-nums transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {flashingKey === `${mission.id}:1` ? '…' : '+1h'}
                        </button>
                      </div>
                    )}
                    <span className="text-xs font-semibold text-[#0f3854] flex items-center group-hover:translate-x-1 transition-transform">
                      <span>Ouvrir</span>
                      <ChevronRight className="w-4 h-4 ml-0.5" />
                    </span>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
      {filteredMissions.length > visibleLimit && (
        <div className="flex items-center justify-between bg-white px-4 py-3 rounded-xl border border-slate-200 text-xs text-slate-600">
          <span>
            Affichage de <strong>{Math.min(visibleLimit, filteredMissions.length)}</strong> sur <strong>{filteredMissions.length}</strong> dossiers correspondants
          </span>
          <div className="flex items-center space-x-2">
            <button
              type="button"
              onClick={() => setVisibleLimit((v) => v + 60)}
              className="px-3 py-1.5 rounded-lg bg-[#0f3854] text-white font-semibold hover:bg-[#164b70] transition-colors cursor-pointer"
            >
              Afficher 60 de plus
            </button>
            <button
              type="button"
              onClick={() => setVisibleLimit(filteredMissions.length)}
              className="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-semibold hover:bg-slate-200 transition-colors cursor-pointer"
            >
              Tout afficher ({filteredMissions.length})
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
