import React, { useState, useEffect } from 'react';
import { Lock, Plus, X, ArrowUp, ArrowDown, AlertTriangle } from 'lucide-react';
import { Invoice, ClientDirectoryEntry } from '@shared/types.js';
import { formatClientAddressLines, hasMissingPostalCode } from '@shared/addressFormat.js';
import { api } from '../api.js';

export interface EditInvoiceSavePayload {
  id: string;
  client_name: string;
  client_address: string;
  case_title: string;
  subject: string;
  client_ref?: string;
  our_ref?: string;
  date?: string;
  advance_amount?: number;
  lines?: Array<{
    id?: string;
    activity_id?: string | null;
    expense_id?: string | null;
    description: string;
    quantity: number;
    time_spent: number | null;
    unit_price_ht: number;
  }>;
}

interface EditInvoiceModalProps {
  invoice: Invoice | null;
  onClose: () => void;
  onSave: (payload: EditInvoiceSavePayload) => Promise<void>;
}

export const EditInvoiceModal: React.FC<EditInvoiceModalProps> = ({
  invoice,
  onClose,
  onSave,
}) => {
  const [clientName, setClientName] = useState('');
  const [clientAddress, setClientAddress] = useState('');
  const [caseTitle, setCaseTitle] = useState('');
  const [subject, setSubject] = useState('');
  const [clientRef, setClientRef] = useState('');
  const [ourRef, setOurRef] = useState('');
  const [invoiceDate, setInvoiceDate] = useState('');
  const [advance, setAdvance] = useState('0');
  const [lines, setLines] = useState<any[]>([]);
  const [saving, setSaving] = useState(false);
  const [savedClients, setSavedClients] = useState<ClientDirectoryEntry[]>([]);

  useEffect(() => {
    if (!invoice) return;
    api.getClients().then((list) => setSavedClients(list || [])).catch(() => {});
    setClientName(invoice.client_name || '');
    const rawAddr = String(invoice.client_address || '').trim();
    setClientAddress(rawAddr === '-' ? '' : rawAddr);
    setCaseTitle(invoice.case_title || '');
    setSubject(invoice.subject || '');
    setClientRef(invoice.client_ref || '');
    setOurRef(invoice.our_ref || invoice.mission_code || '');
    setInvoiceDate(invoice.date || '');
    setAdvance(String(invoice.advance_amount || 0));
    setLines(
      (invoice.lines || []).map((l) => ({
        ...l,
        quantity: String(l.quantity),
        time_spent: l.time_spent !== null && l.time_spent !== undefined ? String(l.time_spent) : '',
        unit_price_ht: String(l.unit_price_ht),
      }))
    );
  }, [invoice]);

  if (!invoice) return null;

  const isSettled = invoice.status === 'regle' || invoice.status === 'regle_partiel';
  const previewLines = formatClientAddressLines(clientName, clientAddress);
  const missingPostalCode = hasMissingPostalCode(clientAddress);
  const matchingClientEntry = savedClients.find(
    (c) =>
      c.billing_address?.trim() &&
      (c.name.trim().toLowerCase() === clientName.trim().toLowerCase() ||
        (clientName.trim().length >= 3 && c.name.toLowerCase().includes(clientName.trim().toLowerCase())))
  );

  const moveLine = (idx: number, delta: -1 | 1) => {
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= lines.length) return;
    setLines((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, item);
      return copy;
    });
  };

  const computedHT = isSettled
    ? Number(invoice.total_ht || 0)
    : Math.round(
        lines.reduce((acc, line) => {
          const q = parseFloat(String(line.quantity).replace(',', '.')) || 1;
          const t = line.time_spent !== '' ? parseFloat(String(line.time_spent).replace(',', '.')) : null;
          const u = parseFloat(String(line.unit_price_ht).replace(',', '.')) || 0;
          return acc + Math.round((t !== null && !isNaN(t) ? q * t : q) * u * 100) / 100;
        }, 0) * 100
      ) / 100;

  const vatRate =
    typeof invoice.vat_rate === 'number' && Number.isFinite(invoice.vat_rate)
      ? invoice.vat_rate
      : 0.2;
  const computedTVA = isSettled
    ? Number(invoice.vat_amount || 0)
    : Math.round(computedHT * vatRate * 100) / 100;
  const parsedAdv = isSettled
    ? Number(invoice.advance_amount || 0)
    : parseFloat(advance.replace(',', '.')) || 0;
  const computedNet = isSettled
    ? Number(invoice.net_payable || 0)
    : Math.round((computedHT + computedTVA - parsedAdv) * 100) / 100;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (isSettled) {
        await onSave({
          id: invoice.id,
          client_name: clientName.trim(),
          client_address: clientAddress.trim(),
          case_title: caseTitle.trim(),
          subject: subject.trim(),
          client_ref: clientRef.trim(),
          our_ref: ourRef.trim(),
        });
      } else {
        const cleanedLines = lines.map((l) => ({
          id: l.id,
          activity_id: l.activity_id,
          expense_id: l.expense_id,
          description: l.description,
          quantity: parseFloat(String(l.quantity).replace(',', '.')) || 1,
          time_spent: l.time_spent !== '' ? parseFloat(String(l.time_spent).replace(',', '.')) : null,
          unit_price_ht: parseFloat(String(l.unit_price_ht).replace(',', '.')) || 0,
        }));
        await onSave({
          id: invoice.id,
          client_name: clientName.trim(),
          client_address: clientAddress.trim(),
          case_title: caseTitle.trim(),
          subject: subject.trim(),
          client_ref: clientRef.trim(),
          our_ref: ourRef.trim(),
          date: invoiceDate.trim() || invoice.date,
          advance_amount: parsedAdv,
          lines: cleanedLines,
        });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs overflow-y-auto">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl p-6 border border-slate-200 space-y-4 text-xs max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <div>
            <h3 className="font-bold text-slate-900 text-sm">
              Modifier la Note d&apos;honoraires N° {invoice.invoice_number} ({invoice.mission_code})
            </h3>
            <p className="text-[11px] text-slate-500">
              {isSettled
                ? "Facture déjà encaissée : vous pouvez corriger le destinataire, l'adresse ou l'objet et retélécharger le PDF ou le Word."
                : "Corrigez librement l'adresse client, la date, l'objet, les heures (Tps) ou les montants : le PDF, le Word (.docx) et les totaux se mettent à jour automatiquement."}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {isSettled && (
          <div className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-[11px]">
            <Lock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">Montants verrouillés (facture {invoice.status === 'regle' ? 'encaissée' : 'partiellement encaissée'}) :</span>{' '}
              les lignes, la date et l&apos;acompte ne sont plus modifiables afin de préserver la cohérence avec l&apos;encaissement enregistré en comptabilité. Pour modifier un montant, émettez un avoir.
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Destinataire & Adresse client */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 bg-slate-50 rounded-xl border border-slate-200">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Destinataire (Client facturé)</label>
              <input
                type="text"
                list="edit-invoice-clients-list"
                value={clientName}
                onChange={(e) => {
                  const val = e.target.value;
                  setClientName(val);
                  const exact = savedClients.find(
                    (c) => c.name.trim().toLowerCase() === val.trim().toLowerCase() && c.billing_address?.trim()
                  );
                  if (exact && !clientAddress.trim()) {
                    setClientAddress(exact.billing_address.trim());
                  }
                }}
                placeholder="ex: HELVETIA"
                className="w-full rounded-lg border-slate-300 p-2 border bg-white font-semibold"
              />
              <datalist id="edit-invoice-clients-list">
                {savedClients.map((c) => (
                  <option key={c.id} value={c.name} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Adresse de facturation (1 ligne par élément)
              </label>
              <textarea
                rows={3}
                value={clientAddress}
                onChange={(e) => setClientAddress(e.target.value)}
                placeholder={"25 Quai Lamandé\n76600 LE HAVRE"}
                className={`w-full rounded-lg p-2 border bg-white leading-snug ${!clientAddress.trim() ? 'border-amber-400 ring-1 ring-amber-200' : 'border-slate-300'}`}
              />
              {!clientAddress.trim() && (
                <div className="mt-1.5 flex flex-col gap-1.5 px-2.5 py-2 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 text-[11px]">
                  <div className="flex items-start gap-1.5 font-semibold">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                    <span>Aucune adresse renseignée : la facture n&apos;affichera que le nom du client.</span>
                  </div>
                  {matchingClientEntry && (
                    <button
                      type="button"
                      onClick={() => setClientAddress(matchingClientEntry.billing_address.trim())}
                      className="self-start px-2 py-1 rounded bg-white border border-amber-300 hover:bg-amber-100 text-[11px] font-bold text-[#0f3854] cursor-pointer"
                    >
                      Remplir l&apos;adresse mémorisée ({matchingClientEntry.name})
                    </button>
                  )}
                </div>
              )}
              {previewLines.length > 0 && (
                <div className="mt-1.5 p-2 rounded-lg bg-white border border-slate-200/80 text-[11px] text-slate-600 leading-tight">
                  <div className="text-[9px] uppercase font-bold text-slate-400 mb-0.5">
                    Aperçu exact bloc destinataire Word &amp; PDF
                  </div>
                  {previewLines.map((line, i) => (
                    <div key={i} className={i === 0 && clientName.trim() ? 'font-semibold text-slate-800' : ''}>
                      {line}
                    </div>
                  ))}
                </div>
              )}
              {missingPostalCode && (
                <div className="mt-1.5 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-medium">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span>Code postal ou ville manquant(e) dans l&apos;adresse destinataire</span>
                </div>
              )}
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Affaire (ligne AFFAIRE imprimée sur le Word)
              </label>
              <input
                type="text"
                value={caseTitle}
                onChange={(e) => setCaseTitle(e.target.value)}
                placeholder="ex: EUROPORTE - Incident moteur DE 18 5028-2249 le 13/04/2026"
                className="w-full rounded-lg border-slate-300 p-2 border bg-white font-semibold text-slate-900"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">V/RÉF. (Référence client / assureur)</label>
                <input
                  type="text"
                  value={clientRef}
                  onChange={(e) => setClientRef(e.target.value)}
                  placeholder="ex: 11126963"
                  className="w-full rounded-lg border-slate-300 p-2 border bg-white font-mono"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">N/RÉF. (Référence dossier VP)</label>
                <input
                  type="text"
                  value={ourRef}
                  onChange={(e) => setOurRef(e.target.value)}
                  placeholder="ex: VP2026916"
                  className="w-full rounded-lg border-slate-300 p-2 border bg-white font-mono font-semibold"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div className="sm:col-span-2">
                <label className="block font-bold text-slate-700 mb-1">Objet de la facture (ligne OBJET)</label>
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Date de facture</label>
                <input
                  type="date"
                  value={invoiceDate}
                  disabled={isSettled}
                  onChange={(e) => setInvoiceDate(e.target.value)}
                  className="w-full rounded-lg border-slate-300 p-2 border bg-white disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Acompte déduit (€)</label>
                <input
                  type="text"
                  value={advance}
                  disabled={isSettled}
                  onChange={(e) => setAdvance(e.target.value)}
                  className="w-full rounded-lg border-slate-300 p-2 border bg-white disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                />
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-800">
                Lignes du tableau de facturation {isSettled && <span className="font-normal text-slate-400">(lecture seule)</span>}
              </span>
              {!isSettled && (
                <button
                  type="button"
                  onClick={() =>
                    setLines([
                      ...lines,
                      { id: `line-new-${Date.now()}`, description: 'Expertise contradictoire', quantity: '1', time_spent: '1', unit_price_ht: '190' },
                    ])
                  }
                  className="text-[#0f3854] hover:underline font-semibold inline-flex items-center space-x-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Ajouter une ligne</span>
                </button>
              )}
            </div>

            <div className="border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-2 px-2.5 text-left">Objet</th>
                    <th className="py-2 px-2 text-center w-20">Qté</th>
                    <th className="py-2 px-2 text-center w-20">Tps (h)</th>
                    <th className="py-2 px-2 text-right w-28">Prix Unit. HT</th>
                    <th className="py-2 px-2.5 text-right w-28">Mt HT calculé</th>
                    {!isSettled && <th className="py-2 px-2 w-20 text-center">Ordre</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lines.map((line, idx) => {
                    const q = parseFloat(String(line.quantity).replace(',', '.')) || 1;
                    const t = line.time_spent !== '' ? parseFloat(String(line.time_spent).replace(',', '.')) : null;
                    const u = parseFloat(String(line.unit_price_ht).replace(',', '.')) || 0;
                    const rowHT = Math.round((t !== null && !isNaN(t) ? q * t : q) * u * 100) / 100;

                    return (
                      <tr key={idx} className={isSettled ? 'bg-slate-50/60' : ''}>
                        <td className="p-1.5">
                          <input
                            type="text"
                            value={line.description || ''}
                            disabled={isSettled}
                            onChange={(e) => {
                              const copy = [...lines];
                              copy[idx] = { ...copy[idx], description: e.target.value };
                              setLines(copy);
                            }}
                            className="w-full border border-slate-200 rounded px-2 py-1 disabled:bg-slate-100 disabled:text-slate-600 disabled:cursor-not-allowed"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            type="text"
                            value={line.quantity ?? ''}
                            disabled={isSettled}
                            onChange={(e) => {
                              const copy = [...lines];
                              copy[idx] = { ...copy[idx], quantity: e.target.value };
                              setLines(copy);
                            }}
                            className="w-full border border-slate-200 rounded px-1.5 py-1 text-center disabled:bg-slate-100 disabled:text-slate-600 disabled:cursor-not-allowed"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            type="text"
                            value={line.time_spent ?? ''}
                            disabled={isSettled}
                            onChange={(e) => {
                              const copy = [...lines];
                              copy[idx] = { ...copy[idx], time_spent: e.target.value };
                              setLines(copy);
                            }}
                            placeholder="-"
                            className="w-full border border-slate-200 rounded px-1.5 py-1 text-center font-bold text-[#0f3854] disabled:bg-slate-100 disabled:text-slate-600 disabled:cursor-not-allowed"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            type="text"
                            value={line.unit_price_ht ?? ''}
                            disabled={isSettled}
                            onChange={(e) => {
                              const copy = [...lines];
                              copy[idx] = { ...copy[idx], unit_price_ht: e.target.value };
                              setLines(copy);
                            }}
                            className="w-full border border-slate-200 rounded px-1.5 py-1 text-right disabled:bg-slate-100 disabled:text-slate-600 disabled:cursor-not-allowed"
                          />
                        </td>
                        <td className="p-1.5 text-right font-bold text-slate-800 whitespace-nowrap">
                          {rowHT.toFixed(2).replace('.', ',')} €
                        </td>
                        {!isSettled && (
                          <td className="p-1.5 text-center">
                            <div className="inline-flex items-center gap-0.5">
                              <button
                                type="button"
                                onClick={() => moveLine(idx, -1)}
                                disabled={idx === 0}
                                title="Monter la ligne"
                                className="p-1 rounded text-slate-400 hover:text-[#0f3854] hover:bg-slate-100 disabled:opacity-25 disabled:cursor-not-allowed cursor-pointer"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => moveLine(idx, 1)}
                                disabled={idx === lines.length - 1}
                                title="Descendre la ligne"
                                className="p-1 rounded text-slate-400 hover:text-[#0f3854] hover:bg-slate-100 disabled:opacity-25 disabled:cursor-not-allowed cursor-pointer"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                                title="Supprimer la ligne"
                                className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-100">
            <div className="text-xs text-slate-600 space-x-3">
              <span>HT : <strong className="text-slate-900">{computedHT.toFixed(2).replace('.', ',')} €</strong></span>
              <span>
                TVA ({Math.round(vatRate * 100)}%) : <strong>{computedTVA.toFixed(2).replace('.', ',')} €</strong>
              </span>
              <span className="text-[#0f3854] font-extrabold">Net à payer : {computedNet.toFixed(2).replace('.', ',')} €</span>
            </div>
            <div className="flex justify-end space-x-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 border border-slate-300 rounded-lg text-slate-600 cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 bg-[#0f3854] hover:bg-[#16496d] disabled:opacity-50 text-white font-semibold rounded-lg cursor-pointer"
              >
                {saving ? 'Enregistrement…' : 'Enregistrer les modifications'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
