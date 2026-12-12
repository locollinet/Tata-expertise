import React, { useState, useEffect, useMemo } from 'react';
import { Receipt, Check, Download, AlertCircle, AlertTriangle, X, CornerDownRight, ShieldCheck, Search, Edit3, Layers, ArrowRight, ChevronDown, ChevronUp, Trash2, Plus, ArrowUp, ArrowDown, FileText, RotateCcw, Mail, Copy } from 'lucide-react';
import { Invoice, Mission, ClientDirectoryEntry, Expense } from '@shared/types.js';
import { buildDefaultInvoiceCaseTitle, hasMissingPostalCode } from '@shared/addressFormat.js';
import { isInvoiceOverdue4Months } from '@shared/invoiceUtils.js';
import { api } from '../api.js';
import { flushPendingSyncToFirestore } from '../utils/firestoreSync.js';
import { syncFileToLocalMacFolder, syncComptaFileToMac } from '../utils/localFolderSync.js';
import { EditInvoiceModal } from '../components/EditInvoiceModal.js';

interface BillingViewProps {
  missions: Mission[];
  initialMissionCode?: string;
  onRefreshMissions: () => void;
  onNavigateToMission?: (codeOrId: string) => void;
  onEditExpense?: (exp: Expense) => void;
  refreshKey?: number;
}

export const BillingView: React.FC<BillingViewProps> = ({
  missions,
  initialMissionCode,
  onRefreshMissions,
  onNavigateToMission,
  onEditExpense,
  refreshKey,
}) => {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [savedClients, setSavedClients] = useState<ClientDirectoryEntry[]>([]);
  const [addressAutoFilled, setAddressAutoFilled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [missionSearch, setMissionSearch] = useState('');
  const [showSearchResults, setShowSearchResults] = useState(false);
  const [includeClosed, setIncludeClosed] = useState(false);
  const [confirmCancelInvoiceId, setConfirmCancelInvoiceId] = useState<string | null>(null);
  const [confirmDeleteInvoiceId, setConfirmDeleteInvoiceId] = useState<string | null>(null);
  const [deleteReleaseItems, setDeleteReleaseItems] = useState<boolean>(true);

  // Ne JAMAIS pré-sélectionner un dossier par défaut : Valentine choisit elle-même ce qu'elle veut facturer
  const [selectedMissionId, setSelectedMissionId] = useState<string>(
    initialMissionCode
      ? (missions.find(m => m.code.toLowerCase() === initialMissionCode.toLowerCase() || m.id.toLowerCase() === initialMissionCode.toLowerCase())?.id || '')
      : ''
  );

  // File multi-dossiers prêts à facturer (triés : paliers atteints d'abord, puis plus gros montant HT)
  const billableMissionsQueue = useMemo(() => {
    return missions
      .filter(m => (Number(m.total_unbilled_ht) || 0) > 0 || (Number(m.unbilled_hours) || 0) > 0)
      .map(m => {
        const threshold = Number(m.custom_billing_threshold) || 3500;
        const unbilledHt = Number(m.total_unbilled_ht) || 0;
        return {
          ...m,
          threshold,
          overThreshold: unbilledHt >= threshold,
        };
      })
      .sort((a, b) => {
        if (a.overThreshold !== b.overThreshold) return a.overThreshold ? -1 : 1;
        return (Number(b.total_unbilled_ht) || 0) - (Number(a.total_unbilled_ht) || 0);
      });
  }, [missions]);

  const [batchSelectedIds, setBatchSelectedIds] = useState<string[]>([]);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<string | null>(null);
  const [batchResult, setBatchResult] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [showAllQueue, setShowAllQueue] = useState(false);

  const selectedMissionObj = useMemo(
    () => missions.find(m => m.id === selectedMissionId) || null,
    [missions, selectedMissionId]
  );

  const nextBillableMission = useMemo(
    () => billableMissionsQueue.find(m => m.id !== selectedMissionId) || null,
    [billableMissionsQueue, selectedMissionId]
  );

  const filteredMissions = useMemo(() => {
    const q = missionSearch.trim().toLowerCase();
    return missions.filter(m => {
      if (!includeClosed && m.status === 'cloture' && m.code !== initialMissionCode && m.id !== selectedMissionId) return false;
      if (!q) return true;
      return (
        m.code.toLowerCase().includes(q) ||
        m.title.toLowerCase().includes(q) ||
        (m.insurance_client || '').toLowerCase().includes(q) ||
        (m.insured_party || '').toLowerCase().includes(q)
      );
    });
  }, [missions, missionSearch, includeClosed, initialMissionCode, selectedMissionId]);
  const [missionDetail, setMissionDetail] = useState<any>(null);
  const [selectedActivities, setSelectedActivities] = useState<string[]>([]);
  const [selectedExpenses, setSelectedExpenses] = useState<string[]>([]);
  const [groupByCategory, setGroupByCategory] = useState(true);
  const [caseTitle, setCaseTitle] = useState('');
  const [subject, setSubject] = useState('');
  const [prepClientRef, setPrepClientRef] = useState('');
  const [prepOurRef, setPrepOurRef] = useState('');
  const [prepDate, setPrepDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [prepClientName, setPrepClientName] = useState('');
  const [prepClientAddress, setPrepClientAddress] = useState('');
  const [prepLines, setPrepLines] = useState<Array<{ desc: string; qty: string; tps: string; unit: string }>>([]);
  const [prepLinesCustomized, setPrepLinesCustomized] = useState(false);
  const [proformaBusy, setProformaBusy] = useState<'docx' | 'pdf' | null>(null);
  const [advanceAmount, setAdvanceAmount] = useState('0');
  const [enableCoInsurance, setEnableCoInsurance] = useState(false);
  const [coInsurers, setCoInsurers] = useState<Array<{ name: string; percentage: number; ref: string }>>([
    { name: '', percentage: 50, ref: '' },
    { name: '', percentage: 50, ref: '' },
  ]);
  const [prepError, setPrepError] = useState<string | null>(null);
  const [prepSuccess, setPrepSuccess] = useState<string | null>(null);
  const [lastEmittedInvoice, setLastEmittedInvoice] = useState<Invoice | null>(null);
  const [prepBusyMode, setPrepBusyMode] = useState<'draft' | 'emit' | null>(null);
  const [registerFilter, setRegisterFilter] = useState<string | 'all'>('all');
  const [yearFilter, setYearFilter] = useState<string>('2026');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState<number>(100);
  const [invoiceSearchQuery, setInvoiceSearchQuery] = useState('');

  // Tous les brouillons en cours (toujours visibles en haut, indépendamment des filtres du registre)
  const allDraftInvoices = useMemo(
    () => invoices.filter((inv) => inv.status === 'brouillon'),
    [invoices]
  );

  // Calcul temps réel du prochain numéro séquentiel global de facture (tous dossiers confondus)
  const nextGlobalInvoiceNumber = useMemo(() => {
    const year = Math.max(
      2026,
      ...invoices.map((i) => parseInt(String(i.invoice_number || '').slice(0, 4), 10) || 2026)
    );
    const prefix = `${year}-`;
    let maxSeq = 110;
    for (const inv of invoices) {
      const numStr = String(inv.invoice_number || '').trim();
      if (numStr.startsWith(prefix)) {
        const tail = numStr.slice(prefix.length).replace(/[^0-9]/g, '');
        const parsed = parseInt(tail, 10);
        if (!isNaN(parsed) && parsed > maxSeq) maxSeq = parsed;
      }
    }
    return `${year}-${String(maxSeq + 1).padStart(3, '0')}`;
  }, [invoices]);

  // Inline activity hours editing state
  const [editingActivityId, setEditingActivityId] = useState<string | null>(null);
  const [editingHoursVal, setEditingHoursVal] = useState<string>('');

  // Draft / Invoice Edit Modal state
  const [editingInvoice, setEditingInvoice] = useState<Invoice | null>(null);

  // Payment modal state
  const [paymentModalInvoice, setPaymentModalInvoice] = useState<Invoice | null>(null);
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().slice(0, 10));
  const [paymentMethod, setPaymentMethod] = useState('Virement');
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentPayerName, setPaymentPayerName] = useState('');
  const [paymentSplitIndex, setPaymentSplitIndex] = useState<number | undefined>(undefined);
  const [paymentModalError, setPaymentModalError] = useState<string | null>(null);
  const [paymentSaving, setPaymentSaving] = useState(false);
  const [emittingInvoiceId, setEmittingInvoiceId] = useState<string | null>(null);

  // Credit Note (Avoir) state
  const [creditNoteModalInvoice, setCreditNoteModalInvoice] = useState<Invoice | null>(null);
  const [creditReason, setCreditReason] = useState('');
  const [creditSaving, setCreditSaving] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{ type: 'success' | 'error'; message: string; invoice?: Invoice } | null>(null);

  // Email Relance (Apple Mail / OVH Option A) state
  const [relanceModalInvoice, setRelanceModalInvoice] = useState<Invoice | null>(null);
  const [relanceTo, setRelanceTo] = useState('');
  const [relanceSubject, setRelanceSubject] = useState('');
  const [relanceBody, setRelanceBody] = useState('');
  const [relanceCopied, setRelanceCopied] = useState(false);

  const loadInvoices = async () => {
    try {
      const invs = await api.getInvoices();
      setInvoices(invs);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const loadSelectedMission = async () => {
    if (!selectedMissionId) {
      setMissionDetail(null);
      setSelectedActivities([]);
      setSelectedExpenses([]);
      setPrepLines([]);
      setPrepLinesCustomized(false);
      return;
    }
    try {
      const detail = await api.getMission(selectedMissionId);
      setMissionDetail(detail);
      const unbilledActIds = detail.activities?.filter((a: any) => a.status === 'a_facturer').map((a: any) => a.id) || [];
      const unbilledExpIds = detail.expenses?.filter((e: any) => e.status === 'a_facturer' && e.is_refacturable !== 0).map((e: any) => e.id) || [];
      setSelectedActivities(unbilledActIds);
      setSelectedExpenses(unbilledExpIds);
      setPrepLinesCustomized(false);
      setPrepClientName(detail.insurance_client || '');
      const rawMissionAddr = String(detail.billing_address || '').trim();
      const hasRawMissionAddr = Boolean(rawMissionAddr && rawMissionAddr !== '-' && rawMissionAddr.toLowerCase() !== 'n/a');
      const serverResolvedAddr = String(detail.resolved_billing_address || '').trim();
      const matchedDirectoryClient = savedClients.find(
        (c) => c.name.trim().toLowerCase() === String(detail.insurance_client || '').trim().toLowerCase() && c.billing_address?.trim()
      );
      const finalAddr = hasRawMissionAddr
        ? rawMissionAddr
        : (serverResolvedAddr || matchedDirectoryClient?.billing_address?.trim() || '');
      setPrepClientAddress(finalAddr);
      setAddressAutoFilled(!hasRawMissionAddr && Boolean(finalAddr));
      setPrepClientRef(detail.case_reference || '');
      setPrepOurRef(detail.code || '');
      setPrepDate(new Date().toISOString().slice(0, 10));
      setCaseTitle(buildDefaultInvoiceCaseTitle(detail));
      const lastEmittedInv = (detail.invoices || []).find(
        (i: any) => i.status !== 'brouillon' && i.status !== 'annule'
      );
      const lastInvDate = detail.last_invoice_date || lastEmittedInv?.date || null;
      const refDate = lastInvDate || detail.reception_date || new Date().toISOString().slice(0, 10);
      setSubject(`Mission d’expertise depuis le ${String(refDate).split('-').reverse().join('/')}`);
    } catch (err) {
      console.error(err);
    }
  };

  useEffect(() => {
    loadInvoices();
    api.getClients().then((list) => setSavedClients(list || [])).catch(() => {});
  }, []);

  useEffect(() => {
    if (initialMissionCode && missions.length > 0) {
      const target = initialMissionCode.trim().toLowerCase();
      const match = missions.find(m => m.code.toLowerCase() === target || m.id.toLowerCase() === target);
      if (match) setSelectedMissionId(match.id);
    }
  }, [missions, initialMissionCode]);

  useEffect(() => {
    loadSelectedMission();
  }, [selectedMissionId, refreshKey]);

  const currentMissionCode = missions.find(m => m.id === selectedMissionId)?.code || missionDetail?.code;
  const currentMissionDrafts = useMemo(
    () =>
      currentMissionCode
        ? allDraftInvoices.filter(
            (inv) => (inv.mission_code || '').toLowerCase() === currentMissionCode.toLowerCase()
          )
        : [],
    [allDraftInvoices, currentMissionCode]
  );
  const missionInvoicesCount = currentMissionCode
    ? invoices.filter(inv => (inv.mission_code || '').toLowerCase() === currentMissionCode.toLowerCase()).length
    : 0;

  const missionsWithInvoices = useMemo(() => {
    const counts: Record<string, number> = {};
    invoices.forEach(inv => {
      const code = inv.mission_code || 'Sans_dossier';
      counts[code] = (counts[code] || 0) + 1;
    });
    return Object.entries(counts).sort((a, b) => b[1] - a[1]);
  }, [invoices]);

  const availableYears = useMemo(() => {
    const yrs = new Set<string>();
    invoices.forEach((inv) => {
      const y = String(inv.invoice_number || inv.date || '').slice(0, 4);
      if (/^20\d\d$/.test(y)) yrs.add(y);
    });
    return Array.from(yrs).sort((a, b) => b.localeCompare(a));
  }, [invoices]);

  const overdue4MonthsCount = useMemo(
    () => invoices.filter((inv) => isInvoiceOverdue4Months(inv)).length,
    [invoices]
  );

  const displayedInvoices = useMemo(() => {
    let list = invoices;
    if (overdueOnly) {
      list = list.filter((inv) => isInvoiceOverdue4Months(inv));
    }
    if (registerFilter !== 'all') {
      list = list.filter(inv => (inv.mission_code || '').toLowerCase() === registerFilter.toLowerCase());
    }
    const q = invoiceSearchQuery.trim().toLowerCase();
    // When searching across all invoices, filtering a specific dossier, or viewing overdue >4m, search all years
    if (yearFilter !== 'all' && !q && registerFilter === 'all' && !overdueOnly) {
      list = list.filter(inv => String(inv.invoice_number || inv.date || '').startsWith(yearFilter));
    }
    if (!q) return list;
    return list.filter(inv =>
      (inv.invoice_number || '').toLowerCase().includes(q) ||
      (inv.mission_code || '').toLowerCase().includes(q) ||
      (inv.client_name || '').toLowerCase().includes(q) ||
      (inv.subject || '').toLowerCase().includes(q)
    );
  }, [invoices, registerFilter, yearFilter, invoiceSearchQuery, overdueOnly]);

  const paginatedInvoices = useMemo(() => displayedInvoices.slice(0, visibleLimit), [displayedInvoices, visibleLimit]);

  // Live calculation of preview amounts (memoized so groupedPreviewLines stays referentially stable)
  const unbilledActivities = useMemo(
    () => missionDetail?.activities?.filter((a: any) => a.status === 'a_facturer') || [],
    [missionDetail]
  );
  const unbilledExpenses = useMemo(
    () => missionDetail?.expenses?.filter((e: any) => e.status === 'a_facturer' && e.is_refacturable !== 0) || [],
    [missionDetail]
  );

  const selectedActItems = useMemo(
    () => unbilledActivities.filter((a: any) => selectedActivities.includes(a.id)),
    [unbilledActivities, selectedActivities]
  );
  const selectedExpItems = useMemo(
    () => unbilledExpenses.filter((e: any) => selectedExpenses.includes(e.id)),
    [unbilledExpenses, selectedExpenses]
  );

  const totalHTActivities = selectedActItems.reduce((acc: number, a: any) => acc + a.total_ht, 0);
  const totalHTExpenses = selectedExpItems.reduce((acc: number, e: any) => acc + e.total_ht, 0);
  const rawMissionVat = missionDetail?.custom_vat_rate;
  const missionVatRate =
    rawMissionVat !== null && rawMissionVat !== undefined && rawMissionVat !== '' && Number.isFinite(Number(rawMissionVat))
      ? (Number(rawMissionVat) > 1 ? Number(rawMissionVat) / 100 : Number(rawMissionVat))
      : 0.20;

  // Live preview of grouped invoice lines (matching Valentine's Excel/Word table)
  const groupedPreviewLines = useMemo(() => {
    if (!groupByCategory) {
      return [
        ...selectedActItems.map((a: any) => ({
          desc: a.label === 'Étude de documents, analyse, gestion du dossier'
            ? 'Étude de documents, gestion du dossier'
            : a.label,
          qty: 1,
          tps: a.hours,
          unit: a.hourly_rate,
          total: a.total_ht,
        })),
        ...selectedExpItems.map((e: any) => ({
          desc: e.label,
          qty: e.quantity,
          tps: 1,
          unit: e.unit_price,
          total: e.total_ht,
        })),
      ];
    }

    const preview: Array<{ desc: string; qty: number; tps: number | null; unit: number; total: number }> = [];
    const pushActGroup = (acts: any[], label: string) => {
      if (acts.length === 0) return;
      const sumH = Math.round(acts.reduce((s, a) => s + Number(a.hours), 0) * 100) / 100;
      const exactHT = Math.round(acts.reduce((s, a) => s + Number(a.total_ht), 0) * 100) / 100;
      const firstRate = Number(acts[0].hourly_rate);
      const allSameRate = acts.every((a) => Number(a.hourly_rate) === firstRate);
      const unitRate = allSameRate
        ? firstRate
        : (sumH > 0 ? Math.round((exactHT / sumH) * 100) / 100 : firstRate);
      preview.push({
        desc: label,
        qty: 1,
        tps: sumH,
        unit: unitRate,
        total: allSameRate ? Math.round(sumH * unitRate * 100) / 100 : exactHT,
      });
    };

    const etudeActs = selectedActItems.filter((a: any) => ['etude_documents', 'analyse', 'echanges_tel'].includes(a.category));
    const expActs = selectedActItems.filter((a: any) => ['expertise', 'reunion'].includes(a.category));
    const reunionAssureursActs = selectedActItems.filter((a: any) => ['reunion_assureurs', 'visio'].includes(a.category));
    const reunionAssureActs = selectedActItems.filter((a: any) => a.category === 'reunion_assure');
    const depActs = selectedActItems.filter((a: any) => a.category === 'deplacement');
    const redActs = selectedActItems.filter((a: any) => a.category === 'redaction');

    // 1. Étude de documents, gestion du dossier (sans "analyse")
    pushActGroup(etudeActs, 'Étude de documents, gestion du dossier');

    // 2. Expertise
    if (expActs.length > 0) {
      const lastDate = expActs[expActs.length - 1].date ? expActs[expActs.length - 1].date.split('-').reverse().join('/') : '';
      pushActGroup(expActs, lastDate ? `Expertise du ${lastDate}` : 'Expertise');
    }

    // 3. Réunion avec les assureurs
    pushActGroup(reunionAssureursActs, 'Réunion avec les assureurs');

    // 4. Réunion avec l’assuré
    pushActGroup(reunionAssureActs, 'Réunion avec l’assuré');

    // 5. Déplacement expert
    pushActGroup(depActs, 'Déplacement expert');

    // 6. Frais de déplacement (train, avion, transports)
    const trainExps = selectedExpItems.filter((e: any) => e.category === 'train');
    if (trainExps.length > 0) {
      const sumTrain = Math.round(trainExps.reduce((s: number, e: any) => s + Number(e.total_ht), 0) * 100) / 100;
      preview.push({ desc: 'Frais de déplacement (train)', qty: 1, tps: 1, unit: sumTrain, total: sumTrain });
    }
    const avionExps = selectedExpItems.filter((e: any) => e.category === 'avion');
    if (avionExps.length > 0) {
      const sumAvion = Math.round(avionExps.reduce((s: number, e: any) => s + Number(e.total_ht), 0) * 100) / 100;
      preview.push({ desc: 'Frais de déplacement (avion)', qty: 1, tps: 1, unit: sumAvion, total: sumAvion });
    }
    const transportExps = selectedExpItems.filter((e: any) => e.category === 'transport');
    if (transportExps.length > 0) {
      const sumTransport = Math.round(transportExps.reduce((s: number, e: any) => s + Number(e.total_ht), 0) * 100) / 100;
      preview.push({ desc: 'Frais de transport', qty: 1, tps: 1, unit: sumTransport, total: sumTransport });
    }

    // 7. Frais kilométriques
    const kmExps = selectedExpItems.filter((e: any) => e.category === 'km');
    if (kmExps.length > 0) {
      const sumKm = Math.round(kmExps.reduce((s: number, e: any) => s + Number(e.quantity), 0) * 100) / 100;
      const exactKmHT = Math.round(kmExps.reduce((s: number, e: any) => s + Number(e.total_ht), 0) * 100) / 100;
      const firstKmRate = Number(kmExps[0].unit_price);
      const allSameKmRate = kmExps.every((e: any) => Number(e.unit_price) === firstKmRate);
      const rate = allSameKmRate ? firstKmRate : (sumKm > 0 ? Math.round((exactKmHT / sumKm) * 100) / 100 : firstKmRate);
      preview.push({
        desc: 'Frais kilométriques',
        qty: 1,
        tps: sumKm,
        unit: rate,
        total: allSameKmRate ? Math.round(sumKm * rate * 100) / 100 : exactKmHT,
      });
    }

    // 8 à 13. Autres frais spécifiques
    const pushExpGroup = (cats: string[], defaultLabel: string) => {
      const matching = selectedExpItems.filter((e: any) => cats.includes(e.category));
      if (matching.length === 0) return;
      const sum = Math.round(matching.reduce((s: number, e: any) => s + Number(e.total_ht), 0) * 100) / 100;
      preview.push({ desc: defaultLabel, qty: 1, tps: 1, unit: sum, total: sum });
    };

    pushExpGroup(['peage'], 'Péage');
    pushExpGroup(['location_voiture'], 'Voiture de location');
    pushExpGroup(['repas'], 'Repas');
    pushExpGroup(['hotel'], 'Hôtel');
    pushExpGroup(['parking'], 'Parking');
    pushExpGroup(['taxi'], 'Taxi');
    pushExpGroup(['peage_parking'], 'Parking / Péage');
    pushExpGroup(['autre'], 'Autre frais de déplacement');

    // 14. Rédaction Expert
    pushActGroup(redActs, 'Rédaction Expert');
    return preview;
  }, [selectedActItems, selectedExpItems, groupByCategory]);

  // Synchronise les lignes éditables depuis les pointages tant que Valentine n'a pas personnalisé le tableau
  useEffect(() => {
    if (!prepLinesCustomized) {
      setPrepLines(
        groupedPreviewLines.map((gl) => ({
          desc: gl.desc,
          qty: String(gl.qty),
          tps: gl.tps !== null && gl.tps !== undefined ? String(gl.tps) : '',
          unit: String(gl.unit),
        }))
      );
    }
  }, [groupedPreviewLines, prepLinesCustomized]);

  const computeLineHT = (ln: { qty: string; tps: string; unit: string }) => {
    const q = parseFloat(String(ln.qty).replace(',', '.')) || 1;
    const t = ln.tps !== '' ? parseFloat(String(ln.tps).replace(',', '.')) : null;
    const u = parseFloat(String(ln.unit).replace(',', '.')) || 0;
    return Math.round((t !== null && !isNaN(t) ? q * t : q) * u * 100) / 100;
  };

  const calculatedHT = useMemo(() => {
    if (prepLinesCustomized) {
      return Math.round(prepLines.reduce((acc, ln) => acc + computeLineHT(ln), 0) * 100) / 100;
    }
    if (groupedPreviewLines.length > 0) {
      return Math.round(groupedPreviewLines.reduce((acc, gl) => acc + Number(gl.total || 0), 0) * 100) / 100;
    }
    return 0;
  }, [prepLinesCustomized, prepLines, groupedPreviewLines]);

  const calculatedTVA = Math.round(calculatedHT * missionVatRate * 100) / 100;
  const calculatedTTC = Math.round((calculatedHT + calculatedTVA) * 100) / 100;
  const parsedAdvance = parseFloat(advanceAmount.replace(',', '.')) || 0;
  const calculatedNetPayable = Math.round((calculatedTTC - parsedAdvance) * 100) / 100;

  const movePrepLine = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= prepLines.length) return;
    setPrepLinesCustomized(true);
    setPrepLines((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const buildCleanedPrepLines = () =>
    prepLines
      .filter((l) => l.desc.trim() !== '')
      .map((l) => ({
        description: l.desc.trim(),
        quantity: parseFloat(String(l.qty).replace(',', '.')) || 1,
        time_spent: l.tps !== '' ? parseFloat(String(l.tps).replace(',', '.')) : null,
        unit_price_ht: parseFloat(String(l.unit).replace(',', '.')) || 0,
      }));

  const handleToggleActivity = (id: string) => {
    setPrepLinesCustomized(false);
    setSelectedActivities(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const handleToggleExpense = (id: string) => {
    setPrepLinesCustomized(false);
    setSelectedExpenses(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const handleSaveInlineHours = async (actId: string) => {
    const newHours = parseFloat(editingHoursVal.replace(',', '.'));
    if (isNaN(newHours) || newHours <= 0) return;
    try {
      await api.updateActivity(actId, { hours: newHours });
      setEditingActivityId(null);
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      loadSelectedMission();
      onRefreshMissions();
      void flushPendingSyncToFirestore();
    } catch (err: any) {
      setPrepError(err.message);
    }
  };

  const handlePrepareInvoice = async (emitImmediately = false) => {
    setPrepError(null);
    setPrepSuccess(null);
    const cleanedCustomLines = buildCleanedPrepLines();
    if (selectedActivities.length === 0 && selectedExpenses.length === 0 && cleanedCustomLines.length === 0) {
      setPrepError("Veuillez sélectionner au moins un élément non facturé ou saisir une ligne.");
      return;
    }

    setPrepBusyMode(emitImmediately ? 'emit' : 'draft');
    try {
      const splitPayload = enableCoInsurance
        ? coInsurers.filter(c => c.name.trim()).map(c => {
            const pct = Number(c.percentage) || 0;
            return {
              name: c.name.trim(),
              payer_name: c.name.trim(),
              percentage: pct,
              ref: c.ref.trim(),
              amount_ht: Math.round((calculatedHT * pct) / 100 * 100) / 100,
              amount_ttc: Math.round((calculatedNetPayable * pct) / 100 * 100) / 100,
              net_payable: Math.round((calculatedNetPayable * pct) / 100 * 100) / 100,
              paid: false,
            };
          })
        : null;

      const res = await api.prepareInvoice({
        mission_id: selectedMissionId,
        activity_ids: selectedActivities,
        expense_ids: selectedExpenses,
        subject,
        case_title: caseTitle.trim() || undefined,
        client_ref: prepClientRef.trim(),
        our_ref: prepOurRef.trim() || undefined,
        date: prepDate || undefined,
        advance_amount: parsedAdvance,
        group_by_category: groupByCategory,
        split_details: splitPayload,
        client_name: prepClientName.trim() || undefined,
        client_address: prepClientAddress.trim() || undefined,
        custom_lines: cleanedCustomLines.length > 0 ? cleanedCustomLines : undefined,
        emit_immediately: emitImmediately,
      });

      if (emitImmediately) {
        const emittedStub = res.invoiceId
          ? ({
              id: res.invoiceId,
              invoice_number: res.nextNum,
              mission_code: currentMissionCode || '',
              date: prepDate || new Date().toISOString().slice(0, 10),
            } as Invoice)
          : null;
        setLastEmittedInvoice(emittedStub);
        setPrepSuccess(
          `Facture N° ${res.nextNum} (${res.netPayable.toFixed(2).replace('.', ',')} € TTC) émise — prête à être téléchargée en PDF ou Word ci-contre (elle entrera en compta à son encaissement).`
        );
      } else {
        setLastEmittedInvoice(null);
        setPrepSuccess(
          `Brouillon N° ${res.nextNum} (${res.netPayable.toFixed(2).replace('.', ',')} € TTC) créé. Retrouvez-le dans l'encadré « Factures en préparation » en haut de la page pour télécharger le PDF/Word, modifier ou valider l'émission.`
        );
      }

      setPrepLinesCustomized(false);
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      await loadInvoices();
      await loadSelectedMission();
      onRefreshMissions();
      void flushPendingSyncToFirestore();

      if (!emitImmediately) {
        const draftsBox = document.getElementById('billing-drafts-section');
        if (draftsBox) draftsBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (err: any) {
      setPrepError(err.message);
    } finally {
      setPrepBusyMode(null);
    }
  };

  const handleExportProforma = async (format: 'docx' | 'pdf') => {
    setPrepError(null);
    setPrepSuccess(null);
    const cleanedLines = buildCleanedPrepLines();
    if (cleanedLines.length === 0) {
      setPrepError("Ajoutez ou cochez au moins une ligne pour générer une proforma.");
      return;
    }
    setProformaBusy(format);
    try {
      const splitPayload = enableCoInsurance
        ? coInsurers.filter(c => c.name.trim()).map(c => {
            const pct = Number(c.percentage) || 0;
            return {
              name: c.name.trim(),
              percentage: pct,
              ref: c.ref.trim(),
              amount_ht: Math.round((calculatedHT * pct) / 100 * 100) / 100,
              net_payable: Math.round((calculatedNetPayable * pct) / 100 * 100) / 100,
            };
          })
        : null;

      const blob = await api.exportProforma(format, {
        mission_id: selectedMissionId || undefined,
        mission_code: currentMissionCode || prepOurRef || '',
        date: prepDate || new Date().toISOString().slice(0, 10),
        client_name: prepClientName.trim() || 'Client',
        client_address: prepClientAddress.trim(),
        case_title: caseTitle.trim(),
        subject: subject.trim(),
        client_ref: prepClientRef.trim(),
        our_ref: prepOurRef.trim() || currentMissionCode || '',
        vat_rate: missionVatRate,
        advance_amount: parsedAdvance,
        split_details: splitPayload,
        lines: cleanedLines,
      });

      const year = (prepDate || new Date().toISOString().slice(0, 10)).slice(0, 4);
      const safeCode = (prepOurRef || currentMissionCode || 'Dossier').replace(/[^a-zA-Z0-9_-]/g, '_');
      const fileName = `Proforma_${year}_${safeCode}.${format}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 2000);

      setPrepSuccess(
        `Proforma téléchargée (${fileName}) — aucun numéro de facture consommé, aucune écriture enregistrée dans le registre ni en comptabilité.`
      );
    } catch (err: any) {
      setPrepError(err.message || `Erreur génération proforma ${format.toUpperCase()}`);
    } finally {
      setProformaBusy(null);
    }
  };

  const toggleBatchMission = (id: string) => {
    setBatchSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const handleSelectOverThresholdBatch = () => {
    const overIds = billableMissionsQueue.filter(m => m.overThreshold).map(m => m.id);
    setBatchSelectedIds(overIds);
  };

  const handleBatchPrepareInvoices = async () => {
    if (batchSelectedIds.length === 0 || batchRunning) return;
    setBatchRunning(true);
    setBatchResult(null);
    const createdNums: string[] = [];
    const errors: string[] = [];

    try {
      for (let i = 0; i < batchSelectedIds.length; i++) {
        const mId = batchSelectedIds[i];
        const mSummary = billableMissionsQueue.find(m => m.id === mId);
        setBatchProgress(`${i + 1}/${batchSelectedIds.length}${mSummary ? ` (${mSummary.code})` : ''}…`);
        try {
          const detail = await api.getMission(mId);
          const actIds = (detail.activities || [])
            .filter((a: any) => a.status === 'a_facturer' && a.billable !== 0)
            .map((a: any) => a.id);
          const expIds = (detail.expenses || [])
            .filter((e: any) => e.status === 'a_facturer' && e.is_refacturable !== 0)
            .map((e: any) => e.id);
          if (actIds.length === 0 && expIds.length === 0) continue;

          const issuedInvoices = (detail.invoices || []).filter(
            (inv: any) => inv.status !== 'brouillon' && inv.status !== 'annule'
          );
          const lastInvDate =
            detail.last_invoice_date ||
            (issuedInvoices.length > 0 ? issuedInvoices[0].date : null);
          const refDate = lastInvDate || detail.reception_date || new Date().toISOString().slice(0, 10);
          const autoSubject = `Mission d’expertise depuis le ${String(refDate).split('-').reverse().join('/')}`;

          const res = await api.prepareInvoice({
            mission_id: mId,
            activity_ids: actIds,
            expense_ids: expIds,
            subject: autoSubject,
            advance_amount: 0,
            group_by_category: true,
          } as any);
          createdNums.push(`${res.nextNum} (${detail.code})`);
        } catch (err: any) {
          errors.push(`${mSummary?.code || mId}: ${err?.message || 'erreur'}`);
        }
      }

      setBatchSelectedIds([]);
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      await loadInvoices();
      await loadSelectedMission();
      onRefreshMissions();
      void flushPendingSyncToFirestore();

      if (createdNums.length > 0) {
        setBatchResult({
          type: 'success',
          message: `${createdNums.length} brouillon${createdNums.length > 1 ? 's' : ''} généré${createdNums.length > 1 ? 's' : ''} dans l'ordre chronologique : ${createdNums.join(', ')}${errors.length > 0 ? ` — ${errors.length} ignoré(s)` : ''}. Retrouvez-les dans l'encadré « Factures en préparation » en haut de la page pour ajuster, télécharger le Word ou valider.`,
        });
      } else {
        setBatchResult({
          type: 'error',
          message: errors.length > 0 ? `Aucun brouillon généré (${errors.join(' ; ')})` : 'Aucun élément non facturé à inclure.',
        });
      }
    } finally {
      setBatchRunning(false);
      setBatchProgress(null);
    }
  };

  const handleDownloadInvoiceDocx = async (inv: Invoice) => {
    try {
      const res = await fetch(`/api/invoices/${inv.id}/docx`);
      if (!res.ok) throw new Error('Erreur lors de la génération Word');
      const blob = await res.blob();
      const fileName = `Facture_${inv.invoice_number}.docx`;

      // Téléchargement unique propre prêt à envoyer au client (Facture_XXXX.docx)
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 2000);

      // Copie silencieuse dans le Finder Mac UNIQUEMENT si connexion dossier natif active (évite les doublons préfixés Compta__/Dossiers__ sur Safari/iOS)
      await syncFileToLocalMacFolder({
        missionCode: inv.mission_code,
        subFolder: 'Factures Honoraires',
        fileName,
        data: blob,
        nativeOnly: true,
      });
      await syncComptaFileToMac({
        month: (inv.date || '').slice(0, 7),
        subFolder: 'Factures_emises',
        fileName,
        data: blob,
        nativeOnly: true,
      });
    } catch (err: any) {
      setActionFeedback({ type: 'error', message: err.message });
    }
  };

  const handleDownloadInvoicePdf = async (inv: Invoice) => {
    try {
      const res = await fetch(`/api/invoices/${inv.id}/pdf`);
      if (!res.ok) throw new Error('Erreur lors de la génération PDF');
      const blob = await res.blob();
      const fileName = `Facture_${inv.invoice_number}.pdf`;

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 2000);

      await syncFileToLocalMacFolder({
        missionCode: inv.mission_code,
        subFolder: 'Factures Honoraires',
        fileName,
        data: blob,
        nativeOnly: true,
      });
    } catch (err: any) {
      setActionFeedback({ type: 'error', message: err.message });
    }
  };

  const openEditInvoiceModal = (inv: Invoice) => {
    setEditingInvoice(inv);
  };

  const handleSaveEditedInvoice = async (payload: {
    id: string;
    client_name: string;
    client_address: string;
    case_title?: string;
    subject: string;
    client_ref?: string;
    our_ref?: string;
    date?: string;
    advance_amount?: number;
    lines?: any[];
  }) => {
    try {
      const updateBody: Record<string, any> = {
        client_name: payload.client_name,
        client_address: payload.client_address,
        subject: payload.subject,
      };
      if (payload.case_title !== undefined) updateBody.case_title = payload.case_title;
      if (payload.client_ref !== undefined) updateBody.client_ref = payload.client_ref;
      if (payload.our_ref !== undefined) updateBody.our_ref = payload.our_ref;
      if (payload.date !== undefined) updateBody.date = payload.date;
      if (payload.advance_amount !== undefined) updateBody.advance_amount = payload.advance_amount;
      if (payload.lines !== undefined) updateBody.lines = payload.lines;

      const res = await api.updateInvoice(payload.id, updateBody);
      setActionFeedback({
        type: 'success',
        message: `${res.message} (Net à payer : ${res.netPayable.toFixed(2).replace('.', ',')} € TTC)`,
      });
      setEditingInvoice(null);
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      await loadInvoices();
      await loadSelectedMission();
      onRefreshMissions();
      void flushPendingSyncToFirestore();
      setTimeout(() => setActionFeedback(null), 5000);
    } catch (err: any) {
      setActionFeedback({ type: 'error', message: err.message });
    }
  };

  const handleEmitInvoice = async (invoiceId: string) => {
    if (emittingInvoiceId) return;
    setEmittingInvoiceId(invoiceId);
    try {
      const targetInv = invoices.find((inv) => inv.id === invoiceId);
      const res = await api.emitInvoice(invoiceId);
      setActionFeedback({
        type: 'success',
        message: targetInv
          ? `Facture N° ${targetInv.invoice_number} émise (entrera en compta à son encaissement). Téléchargez le PDF ou le Word quand vous êtes prête à l'envoyer.`
          : res.message,
        invoice: targetInv,
      });
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      await loadInvoices();
      await loadSelectedMission();
      onRefreshMissions();
      void flushPendingSyncToFirestore();
    } catch (err: any) {
      setActionFeedback({ type: 'error', message: "Erreur : " + err.message });
    } finally {
      setEmittingInvoiceId(null);
    }
  };

  const openRelanceModal = (inv: Invoice) => {
    const dateFr = inv.date ? inv.date.split('-').reverse().join('/') : '';
    const netNum = Number(inv.net_payable || 0);
    const paidNum = Number(inv.paid_amount || 0);
    const remainingNum = Math.max(0, Math.round((netNum - paidNum) * 100) / 100);
    const fmt = (n: number) => n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const refPart = inv.client_ref ? ` — V/Réf. ${inv.client_ref}` : '';

    const subjectText = `Relance facture n° ${inv.invoice_number} — ${inv.case_title || inv.mission_code}`;

    let bodyText: string;
    if (inv.status === 'regle_partiel' && paidNum > 0.01) {
      const priorList = (inv.payments || [])
        .map((p) => `${p.date ? p.date.split('-').reverse().join('/') : ''} : ${fmt(Number(p.amount_ttc || 0))} € (${p.party})`)
        .filter(Boolean);
      const priorDetail = priorList.length > 0 ? ` (${priorList.join(', ')})` : '';
      bodyText = [
        'Madame, Monsieur,',
        '',
        `Sauf erreur de ma comptabilité, la facture n° ${inv.invoice_number} du ${dateFr} d'un montant total de ${fmt(netNum)} € TTC (dossier ${inv.mission_code}${refPart}) reste partiellement impayée à ce jour.`,
        '',
        `Montant déjà encaissé : ${fmt(paidNum)} €${priorDetail}`,
        `Solde restant dû : ${fmt(remainingNum)} € TTC`,
        '',
        'Je vous remercie de bien vouloir régulariser ce solde dans les meilleurs délais.',
        '',
        'Cordialement,',
        'Valentine Pécheux',
        'VP Expertise',
      ].join('\n');
    } else {
      bodyText = [
        'Madame, Monsieur,',
        '',
        `Sauf erreur de ma comptabilité, la facture n° ${inv.invoice_number} du ${dateFr} d'un montant de ${fmt(netNum)} € TTC (dossier ${inv.mission_code}${refPart}) est impayée à ce jour.`,
        '',
        'Je vous remercie de bien vouloir régulariser dans les meilleurs délais.',
        '',
        'Cordialement,',
        'Valentine Pécheux',
        'VP Expertise',
      ].join('\n');
    }

    setRelanceTo(inv.client_email || '');
    setRelanceSubject(subjectText);
    setRelanceBody(bodyText);
    setRelanceCopied(false);
    setRelanceModalInvoice(inv);
  };

  const handleCancelInvoice = async (invoiceId: string) => {
    try {
      const res = await api.cancelInvoice(invoiceId);
      setConfirmCancelInvoiceId(null);
      setActionFeedback({ type: 'success', message: res.message });
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      loadInvoices();
      loadSelectedMission();
      onRefreshMissions();
      void flushPendingSyncToFirestore();
      setTimeout(() => setActionFeedback(null), 4000);
    } catch (err: any) {
      setActionFeedback({ type: 'error', message: "Erreur : " + err.message });
    }
  };

  const handleDeleteInvoice = async (invoiceId: string) => {
    try {
      const res = await api.deleteInvoice(invoiceId, deleteReleaseItems);
      setConfirmDeleteInvoiceId(null);
      setDeleteReleaseItems(true);
      setActionFeedback({ type: 'success', message: res.message });
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      await loadInvoices();
      await loadSelectedMission();
      onRefreshMissions();
      void flushPendingSyncToFirestore();
      setTimeout(() => setActionFeedback(null), 5000);
    } catch (err: any) {
      setActionFeedback({ type: 'error', message: "Erreur : " + err.message });
    }
  };

  const openPaymentModal = (inv: Invoice) => {
    const remaining = Math.round(Math.max(0, Number(inv.net_payable || 0) - Number(inv.paid_amount || 0)) * 100) / 100;
    const splits = Array.isArray(inv.split_details) ? inv.split_details : [];
    const firstUnpaidIdx = splits.findIndex((s) => !s.paid);
    const firstUnpaid = firstUnpaidIdx >= 0 ? splits[firstUnpaidIdx] : null;
    setPaymentModalInvoice(inv);
    setPaymentModalError(null);
    setPaymentDate(new Date().toISOString().slice(0, 10));
    setPaymentMethod('Virement');
    if (firstUnpaid) {
      const partAmt = Number(firstUnpaid.amount_ttc ?? firstUnpaid.net_payable ?? remaining);
      setPaymentAmount(String(Math.round(partAmt * 100) / 100));
      setPaymentPayerName(String(firstUnpaid.payer_name || firstUnpaid.name || inv.client_name || ''));
      setPaymentSplitIndex(firstUnpaidIdx);
    } else {
      setPaymentAmount(String(remaining > 0 ? remaining : inv.net_payable));
      setPaymentPayerName(inv.client_name || '');
      setPaymentSplitIndex(undefined);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentModalInvoice || paymentSaving) return;
    setPaymentModalError(null);
    setPaymentSaving(true);
    try {
      const amt = parseFloat(paymentAmount.replace(/\s+/g, '').replace(',', '.'));
      const res = await api.recordPayment(paymentModalInvoice.id, {
        payment_date: paymentDate,
        payment_method: paymentMethod,
        paid_amount: Number.isFinite(amt) && amt > 0 ? amt : undefined,
        payer_name: paymentPayerName.trim() || undefined,
        split_index: paymentSplitIndex,
        mode: 'add',
      });
      setActionFeedback({ type: 'success', message: res.message });
      setPaymentModalInvoice(null);
      setPaymentModalError(null);
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      await loadInvoices();
      onRefreshMissions();
      void flushPendingSyncToFirestore();
      setTimeout(() => setActionFeedback(null), 5000);
    } catch (err: any) {
      setPaymentModalError("Erreur : " + err.message);
    } finally {
      setPaymentSaving(false);
    }
  };

  const handleCreateCreditNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!creditNoteModalInvoice || !creditReason.trim() || creditSaving) return;
    setCreditSaving(true);
    try {
      const res = await api.createCreditNote({
        original_invoice_id: creditNoteModalInvoice.id,
        reason: creditReason.trim(),
      });
      setActionFeedback({ type: 'success', message: res.message });
      setCreditNoteModalInvoice(null);
      setCreditReason('');
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      await loadInvoices();
      await loadSelectedMission();
      onRefreshMissions();
      void flushPendingSyncToFirestore();
      setTimeout(() => setActionFeedback(null), 4000);
    } catch (err: any) {
      setActionFeedback({ type: 'error', message: "Erreur : " + err.message });
    } finally {
      setCreditSaving(false);
    }
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      {/* Title */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight flex items-center space-x-2">
            <Receipt className="w-5 h-5 text-[#0f3854]" />
            <span>Notes d'honoraires & Facturation</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Format officiel Century Gothic (PDF &amp; Word .docx), gestion des acomptes et suivi des encaissements.
          </p>
        </div>
      </div>

      {/* SECTION DÉDIÉE : BROUILLONS EN PRÉPARATION (toujours visible en haut, impossible à rater) */}
      {allDraftInvoices.length > 0 && (
        <div
          id="billing-drafts-section"
          className="bg-amber-50/90 p-5 rounded-2xl border-2 border-amber-300 shadow-2xs space-y-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-extrabold text-amber-950 uppercase tracking-wide flex items-center gap-2">
                <Receipt className="w-4 h-4 text-amber-700" />
                <span>
                  Facture{allDraftInvoices.length > 1 ? 's' : ''} en préparation / brouillon ({allDraftInvoices.length})
                </span>
              </h2>
              <p className="text-xs text-amber-900/90 mt-0.5">
                Un brouillon n&apos;est pas encore officiel en comptabilité : vérifiez le PDF ou le Word (.docx), ajustez l&apos;adresse/les lignes, puis cliquez sur <strong>Valider &amp; Émettre</strong> (ou <strong>Annuler</strong> pour libérer les pointages).
              </p>
            </div>
          </div>

          <div className="space-y-2">
            {allDraftInvoices.map((draft) => (
              <div
                key={draft.id}
                className="bg-white p-3.5 rounded-xl border border-amber-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-extrabold text-[#0f3854] text-sm">
                      N° {draft.invoice_number}
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 font-bold text-[10px]">
                      Brouillon (non émis)
                    </span>
                    {onNavigateToMission ? (
                      <button
                        type="button"
                        onClick={() => onNavigateToMission(draft.mission_code)}
                        className="font-mono font-bold text-[#0f3854] hover:underline cursor-pointer"
                      >
                        Dossier {draft.mission_code}
                      </button>
                    ) : (
                      <span className="font-mono font-bold text-slate-700">{draft.mission_code}</span>
                    )}
                    <span className="text-slate-400">·</span>
                    <span className="font-semibold text-slate-800">{draft.client_name}</span>
                  </div>
                  <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                    <span>
                      HT : <strong className="text-slate-800">{Number(draft.total_ht || 0).toFixed(2).replace('.', ',')} €</strong>
                    </span>
                    <span>
                      Net à payer TTC : <strong className="text-[#0f3854]">{Number(draft.net_payable || 0).toFixed(2).replace('.', ',')} €</strong>
                    </span>
                    {draft.client_address && (
                      <span className="truncate max-w-md">
                        Adresse : {draft.client_address.replace(/\n+/g, ', ')}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleDownloadInvoiceDocx(draft)}
                    className="inline-flex items-center space-x-1 px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                    title={`Télécharger Facture_${draft.invoice_number}.docx`}
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Word</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownloadInvoicePdf(draft)}
                    className="inline-flex items-center space-x-1 px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                    title={`Télécharger Facture_${draft.invoice_number}.pdf`}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>PDF</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditInvoiceModal(draft)}
                    className="inline-flex items-center space-x-1 px-2.5 py-1.5 bg-sky-50 hover:bg-sky-100 text-[#0f3854] border border-sky-200 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Modifier adresse / lignes</span>
                  </button>
                  <button
                    type="button"
                    disabled={emittingInvoiceId === draft.id}
                    onClick={() => handleEmitInvoice(draft.id)}
                    className="inline-flex items-center space-x-1 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold shadow-2xs transition-colors cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{emittingInvoiceId === draft.id ? 'Émission…' : 'Valider & Émettre'}</span>
                  </button>
                  {confirmCancelInvoiceId === draft.id ? (
                    <span className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded-lg px-2 py-1">
                      <button
                        type="button"
                        onClick={() => handleCancelInvoice(draft.id)}
                        className="px-2 py-0.5 bg-rose-600 hover:bg-rose-700 text-white rounded text-[11px] font-bold cursor-pointer"
                      >
                        Confirmer suppression
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmCancelInvoiceId(null)}
                        className="px-1.5 py-0.5 bg-white hover:bg-slate-100 text-slate-600 rounded text-[11px] font-semibold cursor-pointer"
                      >
                        Non
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmCancelInvoiceId(draft.id)}
                      title="Annuler ce brouillon et libérer les pointages/frais (rien n'est supprimé)"
                      className="inline-flex items-center space-x-1 px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Annuler brouillon</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 0. FILE MULTI-DOSSIERS PRÊTS À FACTURER (Enchaînement 1 clic & Facturation en lot) */}
      {billableMissionsQueue.length > 0 && (
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-3.5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <Layers className="w-4 h-4 text-[#0f3854] shrink-0" />
              <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wide">
                File multi-dossiers à facturer ({billableMissionsQueue.length})
              </h2>
              {billableMissionsQueue.filter(m => m.overThreshold).length > 0 && (
                <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 text-[11px] font-bold">
                  {billableMissionsQueue.filter(m => m.overThreshold).length} palier{billableMissionsQueue.filter(m => m.overThreshold).length > 1 ? 's' : ''} atteint{billableMissionsQueue.filter(m => m.overThreshold).length > 1 ? 's' : ''}
                </span>
              )}
              <span className="text-xs text-slate-500 font-mono">
                Total : {billableMissionsQueue.reduce((s, m) => s + (Number(m.total_unbilled_ht) || 0), 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} € HT
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {billableMissionsQueue.some(m => m.overThreshold) && (
                <button
                  type="button"
                  onClick={handleSelectOverThresholdBatch}
                  disabled={batchRunning}
                  className="px-2.5 py-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-950 text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-50"
                >
                  Cocher paliers atteints ({billableMissionsQueue.filter(m => m.overThreshold).length})
                </button>
              )}
              {batchSelectedIds.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => setBatchSelectedIds([])}
                    disabled={batchRunning}
                    className="px-2 py-1.5 rounded-lg text-[11px] font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    Effacer ({batchSelectedIds.length})
                  </button>
                  <button
                    type="button"
                    onClick={handleBatchPrepareInvoices}
                    disabled={batchRunning}
                    className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-lg bg-[#0f3854] hover:bg-[#16496d] text-white text-xs font-bold shadow-xs transition-colors cursor-pointer disabled:opacity-60"
                  >
                    <Receipt className="w-3.5 h-3.5" />
                    <span>
                      {batchRunning
                        ? `Génération ${batchProgress || '…'}`
                        : `Générer ${batchSelectedIds.length} brouillon${batchSelectedIds.length > 1 ? 's' : ''} en lot`}
                    </span>
                  </button>
                </>
              )}
            </div>
          </div>

          {batchResult && (
            <div className={`p-3 rounded-lg text-xs flex items-start justify-between gap-2 ${
              batchResult.type === 'success'
                ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
                : 'bg-rose-50 border border-rose-200 text-rose-800'
            }`}>
              <div className="flex items-start space-x-2">
                {batchResult.type === 'success' ? (
                  <Check className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                )}
                <span>{batchResult.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setBatchResult(null)}
                className="text-slate-400 hover:text-slate-700 shrink-0 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {(showAllQueue ? billableMissionsQueue : billableMissionsQueue.slice(0, 6)).map((m) => {
              const isSelectedForBatch = batchSelectedIds.includes(m.id);
              const isActiveInEditor = m.id === selectedMissionId;
              return (
                <div
                  key={m.id}
                  className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs transition-all ${
                    isActiveInEditor
                      ? 'bg-sky-50/90 border-[#0f3854] ring-1 ring-[#0f3854]/20'
                      : m.overThreshold
                      ? 'bg-amber-50/40 border-amber-200 hover:border-amber-300'
                      : 'bg-slate-50/70 border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <input
                      type="checkbox"
                      checked={isSelectedForBatch}
                      onChange={() => toggleBatchMission(m.id)}
                      title="Sélectionner pour la facturation en lot"
                      className="rounded border-slate-300 text-[#0f3854] focus:ring-[#0f3854] w-3.5 h-3.5 shrink-0 cursor-pointer"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedMissionId(m.id);
                        setPrepSuccess(null);
                        setPrepError(null);
                      }}
                      className="text-left min-w-0 flex-1 cursor-pointer"
                      title={`Ouvrir ${m.code} dans l'éditeur de note d'honoraires`}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-extrabold text-[#0f3854]">{m.code}</span>
                        {m.overThreshold && (
                          <span className="text-[10px] font-bold text-amber-800 shrink-0" title={`Palier ${m.threshold} € atteint`}>
                            · Palier
                          </span>
                        )}
                      </div>
                      <span className="block truncate text-[11px] text-slate-600">
                        {m.insurance_client || m.title}
                      </span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setSelectedMissionId(m.id);
                      setPrepSuccess(null);
                      setPrepError(null);
                    }}
                    className="text-right shrink-0 cursor-pointer"
                  >
                    <span className="block font-mono font-extrabold text-slate-900">
                      {(Number(m.total_unbilled_ht) || 0).toLocaleString('fr-FR', { maximumFractionDigits: 0 })} €
                    </span>
                    <span className="block text-[10px] text-slate-500 font-mono">
                      {(Number(m.unbilled_hours) || 0).toString().replace('.', ',')} h
                    </span>
                  </button>
                </div>
              );
            })}
          </div>

          {billableMissionsQueue.length > 6 && (
            <div className="flex justify-center pt-0.5">
              <button
                type="button"
                onClick={() => setShowAllQueue(v => !v)}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0f3854] hover:underline cursor-pointer"
              >
                {showAllQueue ? (
                  <>
                    <ChevronUp className="w-3.5 h-3.5" />
                    <span>Réduire la file</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="w-3.5 h-3.5" />
                    <span>Voir les {billableMissionsQueue.length - 6} autres dossiers avec heures à facturer</span>
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      )}

      {/* 1. SECTION PREPARATION DE NOTE D'HONORAIRES */}
      <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-2xs space-y-6">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wide">Nouvelle note d'honoraires</h2>
            <span className="text-[11px] text-slate-400 font-normal">· Préparation détaillée & personnalisation</span>
          </div>

          {/* Sélecteur unique de dossier (champ recherchable unifié) */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 min-w-0">
            <div className="relative flex-1 sm:flex-initial sm:w-[360px] xl:w-[400px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={
                  showSearchResults
                    ? missionSearch
                    : selectedMissionObj
                    ? `${selectedMissionObj.code} — ${selectedMissionObj.title.length > 36 ? `${selectedMissionObj.title.slice(0, 36)}…` : selectedMissionObj.title} (${selectedMissionObj.insurance_client || 'Client'})`
                    : missionSearch
                }
                onFocus={() => {
                  setShowSearchResults(true);
                  setMissionSearch('');
                }}
                onBlur={() => setTimeout(() => setShowSearchResults(false), 160)}
                onChange={(e) => {
                  setMissionSearch(e.target.value);
                  setShowSearchResults(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (filteredMissions.length > 0) {
                      setSelectedMissionId(filteredMissions[0].id);
                      setMissionSearch('');
                      setShowSearchResults(false);
                    }
                  } else if (e.key === 'Escape') {
                    setShowSearchResults(false);
                  }
                }}
                placeholder="Choisir ou rechercher un dossier à facturer..."
                className="w-full text-xs rounded-xl border-slate-300 pl-8 pr-12 py-2 bg-slate-50/80 border focus:bg-white focus:border-[#0f3854] focus:ring-1 focus:ring-[#0f3854] shadow-2xs transition-all font-bold text-slate-900 truncate"
              />
              {selectedMissionId && !showSearchResults && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedMissionId('');
                    setMissionSearch('');
                    setPrepError(null);
                    setPrepSuccess(null);
                  }}
                  title="Fermer ce dossier (aucun dossier sélectionné)"
                  className="absolute right-7 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />

              {showSearchResults && (
                <div className="absolute left-0 right-0 top-full mt-1 z-30 bg-white border border-slate-200 rounded-xl shadow-xl max-h-72 overflow-y-auto divide-y divide-slate-100">
                  {filteredMissions.length === 0 ? (
                    <div className="px-3 py-2.5 text-xs text-slate-400">
                      Aucun dossier trouvé pour « {missionSearch} »
                    </div>
                  ) : (
                    filteredMissions.slice(0, 25).map(m => (
                      <button
                        key={m.id}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setSelectedMissionId(m.id);
                          setMissionSearch('');
                          setShowSearchResults(false);
                        }}
                        className={`w-full text-left px-3 py-2 hover:bg-sky-50 flex items-center justify-between gap-2 text-xs cursor-pointer ${
                          m.id === selectedMissionId ? 'bg-sky-50/80 font-bold text-[#0f3854]' : 'text-slate-800'
                        }`}
                      >
                        <div className="min-w-0 truncate">
                          <span className="font-mono font-bold text-[#0f3854] mr-1.5">{m.code}</span>
                          <span className="truncate">{m.title}</span>
                          {m.status === 'cloture' && (
                            <span className="ml-1.5 text-[10px] font-bold px-1 py-0.5 rounded bg-slate-200 text-slate-600">CLOS</span>
                          )}
                        </div>
                        <span className="text-[11px] font-mono font-semibold text-slate-600 shrink-0">
                          {(m.total_unbilled_ht || 0).toFixed(0)} €
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            <label
              className="inline-flex items-center space-x-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer select-none shrink-0 px-1 py-1 whitespace-nowrap"
              title="Inclure également les dossiers clos / archivés"
            >
              <input
                type="checkbox"
                checked={includeClosed}
                onChange={(e) => setIncludeClosed(e.target.checked)}
                className="rounded border-slate-300 text-[#0f3854] focus:ring-[#0f3854] w-3.5 h-3.5"
              />
              <span>Inclure clos</span>
            </label>
          </div>
        </div>

        {prepError && (
          <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-lg flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{prepError}</span>
          </div>
        )}
        {prepSuccess && (
          <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center space-x-2">
              <Check className="w-4 h-4 shrink-0 text-emerald-600" />
              <span>{prepSuccess}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {lastEmittedInvoice && (
                <>
                  <button
                    type="button"
                    onClick={() => handleDownloadInvoicePdf(lastEmittedInvoice)}
                    className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition-colors cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>Télécharger PDF</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownloadInvoiceDocx(lastEmittedInvoice)}
                    className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Word</span>
                  </button>
                </>
              )}
              {nextBillableMission && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedMissionId(nextBillableMission.id);
                    setPrepSuccess(null);
                    setLastEmittedInvoice(null);
                    setPrepError(null);
                  }}
                  className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-[#0f3854] hover:bg-[#16496d] text-white text-xs font-bold shrink-0 transition-colors cursor-pointer"
                >
                  <span>Suivant : {nextBillableMission.code} ({(Number(nextBillableMission.total_unbilled_ht) || 0).toFixed(0)} €)</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {currentMissionDrafts.length > 0 && (
          <div className="p-3.5 bg-amber-50 border border-amber-300 rounded-xl text-xs text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold">
                  Un brouillon ({currentMissionDrafts.map(d => d.invoice_number).join(', ')}) est déjà en cours pour {currentMissionCode}.
                </span>{' '}
                Les pointages inclus dans ce brouillon sont temporairement réservés. Vous pouvez modifier ce brouillon, télécharger son Word ou le valider ci-dessus.
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => openEditInvoiceModal(currentMissionDrafts[0])}
                className="px-2.5 py-1 bg-white hover:bg-sky-50 text-[#0f3854] border border-amber-300 rounded-lg font-bold cursor-pointer"
              >
                Modifier {currentMissionDrafts[0].invoice_number}
              </button>
              <button
                type="button"
                onClick={() => handleEmitInvoice(currentMissionDrafts[0].id)}
                className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold cursor-pointer"
              >
                Valider &amp; Émettre
              </button>
            </div>
          </div>
        )}

        {/* Empty state when no dossier has been explicitly chosen (never pre-propose a default invoice) */}
        {!selectedMissionId ? (
          <div className="py-10 px-4 text-center bg-slate-50/70 rounded-xl border border-dashed border-slate-300 space-y-2">
            <Receipt className="w-7 h-7 text-slate-400 mx-auto" />
            <p className="text-sm font-bold text-slate-800">
              Aucun dossier sélectionné pour le moment
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Sélectionnez le dossier de votre choix dans la barre de recherche ci-dessus ou cliquez sur un dossier de la file pour préparer une note d&apos;honoraires ou une proforma.
            </p>
          </div>
        ) : (
        /* Unbilled selection grid */
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-4">
            {/* Unbilled activities with inline hours adjustment */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                  Temps pointé ({unbilledActivities.length})
                </span>
                <span className="text-[11px] text-slate-400">
                  Cliquez sur le temps pour ajuster ou arrondir
                </span>
              </div>

              {unbilledActivities.length === 0 ? (
                <p className="text-xs text-slate-400 py-3 bg-slate-50 rounded-lg text-center">
                  {currentMissionDrafts.length > 0
                    ? `Tous les temps de ce dossier sont actuellement dans le brouillon ${currentMissionDrafts[0].invoice_number} ci-dessus.`
                    : 'Compteur à zéro • Aucun temps en attente de facturation sur ce dossier.'}
                </p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden text-xs">
                  {unbilledActivities.map((act: any) => (
                    <div
                      key={act.id}
                      className={`p-3 flex items-center justify-between transition-colors ${
                        selectedActivities.includes(act.id) ? 'bg-sky-50/50' : 'hover:bg-slate-50'
                      }`}
                    >
                      <label className="flex items-center space-x-3 cursor-pointer flex-1">
                        <input
                          type="checkbox"
                          checked={selectedActivities.includes(act.id)}
                          onChange={() => handleToggleActivity(act.id)}
                          className="rounded border-slate-300 text-[#0f3854] focus:ring-[#0f3854]"
                        />
                        <div>
                          <p className="font-semibold text-slate-900">{act.label}</p>
                          <p className="text-slate-500 text-[11px]">
                            {act.date.split('-').reverse().join('/')}
                            {act.notes ? ` — Mémo interne : ${act.notes}` : ''}
                          </p>
                        </div>
                      </label>

                      <div className="text-right flex items-center space-x-3">
                        {editingActivityId === act.id ? (
                          <div className="flex items-center space-x-1">
                            <input
                              type="text"
                              value={editingHoursVal}
                              onChange={(e) => setEditingHoursVal(e.target.value)}
                              className="w-16 text-xs border border-[#0f3854] rounded px-1.5 py-0.5 text-right font-bold"
                              autoFocus
                            />
                            <span className="text-[11px] text-slate-500">h</span>
                            <button
                              type="button"
                              onClick={() => handleSaveInlineHours(act.id)}
                              className="px-2 py-0.5 bg-[#0f3854] text-white rounded text-[10px] font-semibold"
                            >
                              OK
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingActivityId(null)}
                              className="px-1.5 py-0.5 bg-slate-100 text-slate-600 rounded text-[10px]"
                            >
                              ×
                            </button>
                          </div>
                        ) : (
                          <div>
                            <span className="font-bold text-slate-900 block">
                              {act.total_ht.toFixed(2).replace('.', ',')} € HT
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingActivityId(act.id);
                                setEditingHoursVal(String(act.hours));
                              }}
                              title="Cliquer pour ajuster ou arrondir les heures"
                              className="text-[11px] text-[#0f3854] hover:underline font-medium inline-flex items-center space-x-1"
                            >
                              <span>{act.hours.toString().replace('.', ',')} h à {act.hourly_rate} €/h</span>
                              <Edit3 className="w-3 h-3 text-slate-400" />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Unbilled expenses */}
            <div>
              <span className="text-xs font-bold text-slate-700 uppercase tracking-wider block mb-2">
                Frais à refacturer ({unbilledExpenses.length})
              </span>
              {unbilledExpenses.length === 0 ? (
                <p className="text-xs text-slate-400 py-3 bg-slate-50 rounded-lg text-center">
                  Aucun frais en attente pour ce dossier.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden text-xs">
                  {unbilledExpenses.map((exp: any) => (
                    <div
                      key={exp.id}
                      className={`p-3 flex items-center justify-between gap-2 transition-colors ${
                        selectedExpenses.includes(exp.id) ? 'bg-emerald-50/40' : 'hover:bg-slate-50'
                      }`}
                    >
                      <label className="flex items-center space-x-3 cursor-pointer flex-1 min-w-0">
                        <input
                          type="checkbox"
                          checked={selectedExpenses.includes(exp.id)}
                          onChange={() => handleToggleExpense(exp.id)}
                          className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <p className="font-semibold text-slate-900 truncate">{exp.label}</p>
                            {Boolean(exp.sncf_discount_applied) && (
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-violet-50 text-violet-700 border border-violet-200">
                                SNCF ÷0,7{exp.actual_cost_ttc ? ` (payé ${Number(exp.actual_cost_ttc).toFixed(2).replace('.', ',')} €)` : ''}
                              </span>
                            )}
                          </div>
                          <p className="text-slate-500 text-[11px]">
                            {exp.date.split('-').reverse().join('/')} — {exp.quantity} x {exp.unit_price.toFixed(2).replace('.', ',')} €
                          </p>
                        </div>
                      </label>
                      <div className="flex items-center gap-2 shrink-0">
                        <div className="text-right">
                          <span className="font-bold text-slate-900 block">{exp.total_ht.toFixed(2).replace('.', ',')} € HT</span>
                          <span className="text-[11px] text-emerald-700 font-semibold">{exp.total_ttc.toFixed(2).replace('.', ',')} € TTC</span>
                        </div>
                        {onEditExpense && (
                          <button
                            type="button"
                            onClick={() => onEditExpense(exp)}
                            title="Modifier ce frais (date, montant, catégorie, répartition…)"
                            className="p-1.5 rounded-lg text-slate-400 hover:text-[#0f3854] hover:bg-slate-100 transition-colors cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Tableau éditable des lignes imprimées sur le Word et le PDF (tout gérer dans Rocco sans retouche locale) */}
            <div className="bg-slate-50/80 p-4 rounded-xl border border-slate-200/90 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#006A8E] flex items-center space-x-1.5">
                  <Layers className="w-4 h-4 shrink-0" />
                  <span>Lignes de la facture (modifiables directement — Word &amp; PDF identiques)</span>
                </span>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center space-x-1.5 text-[11px] text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={groupByCategory}
                      onChange={(e) => {
                        setPrepLinesCustomized(false);
                        setGroupByCategory(e.target.checked);
                      }}
                      className="rounded border-slate-300 text-[#0f3854] focus:ring-[#0f3854]"
                    />
                    <span>Regrouper par catégorie</span>
                  </label>
                  {prepLinesCustomized && (
                    <button
                      type="button"
                      onClick={() => setPrepLinesCustomized(false)}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 hover:underline cursor-pointer"
                      title="Recalculer automatiquement les lignes depuis les pointages cochés"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Réinitialiser</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setPrepLinesCustomized(true);
                      setPrepLines((prev) => [
                        ...prev,
                        { desc: 'Réunion assureur le ', qty: '1', tps: '1', unit: String(missionDetail?.custom_hourly_rate || 190) },
                      ]);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-[#0f3854] hover:underline cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Ajouter une ligne</span>
                  </button>
                </div>
              </div>

              {prepLines.length === 0 ? (
                <p className="text-xs text-slate-400 py-3 text-center">
                  Cochez des pointages/frais ci-dessus ou cliquez sur « Ajouter une ligne » pour composer la note ou une proforma.
                </p>
              ) : (
                <div className="overflow-x-auto bg-white rounded-lg border border-slate-200">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <th className="py-1.5 px-2 text-left font-bold">Objet (imprimé)</th>
                        <th className="py-1.5 px-1 text-center font-bold w-14">Qté</th>
                        <th className="py-1.5 px-1 text-center font-bold w-16">Tps</th>
                        <th className="py-1.5 px-1 text-right font-bold w-24">PU HT (€)</th>
                        <th className="py-1.5 px-2 text-right font-bold w-24">Mt HT</th>
                        <th className="py-1.5 px-1 text-center font-bold w-20">Ordre</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {prepLines.map((ln, idx) => {
                        const rowHT = computeLineHT(ln);
                        return (
                          <tr key={idx} className="hover:bg-slate-50/50">
                            <td className="p-1">
                              <input
                                type="text"
                                value={ln.desc}
                                onChange={(e) => {
                                  setPrepLinesCustomized(true);
                                  const v = e.target.value;
                                  setPrepLines((prev) => prev.map((it, i) => (i === idx ? { ...it, desc: v } : it)));
                                }}
                                className="w-full border border-slate-200 focus:border-[#0f3854] rounded px-2 py-1 text-xs text-slate-800"
                              />
                            </td>
                            <td className="p-1">
                              <input
                                type="text"
                                value={ln.qty}
                                onChange={(e) => {
                                  setPrepLinesCustomized(true);
                                  const v = e.target.value;
                                  setPrepLines((prev) => prev.map((it, i) => (i === idx ? { ...it, qty: v } : it)));
                                }}
                                className="w-full border border-slate-200 focus:border-[#0f3854] rounded px-1 py-1 text-center text-xs"
                              />
                            </td>
                            <td className="p-1">
                              <input
                                type="text"
                                value={ln.tps}
                                onChange={(e) => {
                                  setPrepLinesCustomized(true);
                                  const v = e.target.value;
                                  setPrepLines((prev) => prev.map((it, i) => (i === idx ? { ...it, tps: v } : it)));
                                }}
                                placeholder="-"
                                className="w-full border border-slate-200 focus:border-[#0f3854] rounded px-1 py-1 text-center text-xs font-bold text-[#0f3854]"
                              />
                            </td>
                            <td className="p-1">
                              <input
                                type="text"
                                value={ln.unit}
                                onChange={(e) => {
                                  setPrepLinesCustomized(true);
                                  const v = e.target.value;
                                  setPrepLines((prev) => prev.map((it, i) => (i === idx ? { ...it, unit: v } : it)));
                                }}
                                className="w-full border border-slate-200 focus:border-[#0f3854] rounded px-1.5 py-1 text-right text-xs"
                              />
                            </td>
                            <td className="p-1.5 text-right font-semibold text-slate-800 whitespace-nowrap">
                              {rowHT.toFixed(2).replace('.', ',')} €
                            </td>
                            <td className="p-1 text-center whitespace-nowrap">
                              <div className="inline-flex items-center gap-0.5">
                                <button
                                  type="button"
                                  onClick={() => movePrepLine(idx, -1)}
                                  disabled={idx === 0}
                                  title="Monter"
                                  className="p-0.5 text-slate-400 hover:text-[#0f3854] disabled:opacity-25 cursor-pointer"
                                >
                                  <ArrowUp className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => movePrepLine(idx, 1)}
                                  disabled={idx === prepLines.length - 1}
                                  title="Descendre"
                                  className="p-0.5 text-slate-400 hover:text-[#0f3854] disabled:opacity-25 cursor-pointer"
                                >
                                  <ArrowDown className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPrepLinesCustomized(true);
                                    setPrepLines((prev) => prev.filter((_, i) => i !== idx));
                                  }}
                                  title="Supprimer cette ligne"
                                  className="p-0.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* Billing Preview & Confirmation Box */}
          <div className="bg-slate-50 p-5 rounded-xl border border-slate-200 space-y-4 flex flex-col justify-between">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-900 uppercase tracking-wider block">
                  Objet & Totaux de la Facture
                </span>
                <span
                  className="px-2.5 py-0.5 rounded-lg bg-[#0f3854] text-white font-mono text-[11px] font-extrabold"
                  title="Numérotation chronologique globale du cabinet (tous dossiers confondus)"
                >
                  Prochain N° : {nextGlobalInvoiceNumber}
                </span>
              </div>

              {/* Historique des factures déjà émises sur ce dossier */}
              {missionDetail?.invoices && missionDetail.invoices.length > 0 && (
                <div className="p-2.5 bg-sky-50/80 border border-sky-200 rounded-lg text-[11px] space-y-1">
                  <span className="font-bold text-[#0f3854] block">
                    Facture(s) déjà émise(s) sur {missionDetail.code} ({missionDetail.invoices.length}) :
                  </span>
                  {missionDetail.invoices.slice(0, 3).map((prevInv: any) => (
                    <div key={prevInv.id} className="flex items-center justify-between text-slate-700">
                      <span>
                        N° <strong>{prevInv.invoice_number}</strong> du{' '}
                        {(prevInv.date || '').split('-').reverse().join('/')}
                      </span>
                      <span className="font-semibold">
                        {Number(prevInv.total_ht).toFixed(2).replace('.', ',')} € HT
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Destinataire & Adresse imprimée sur la facture */}
              <div className={`p-3 bg-white rounded-lg border space-y-2 ${!prepClientAddress.trim() ? 'border-amber-300 ring-1 ring-amber-200' : 'border-slate-200'}`}>
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[11px] font-bold text-slate-700">
                    DESTINATAIRE &amp; ADRESSE (imprimés sur Word &amp; PDF)
                  </label>
                  <span className="text-[10px] text-slate-400">1 ligne par élément</span>
                </div>
                <input
                  type="text"
                  list="billing-saved-clients-list"
                  value={prepClientName}
                  onChange={(e) => {
                    const nextName = e.target.value;
                    setPrepClientName(nextName);
                    const match = savedClients.find(
                      (c) => c.name.trim().toLowerCase() === nextName.trim().toLowerCase() && c.billing_address?.trim()
                    );
                    if (match && (!prepClientAddress.trim() || addressAutoFilled)) {
                      setPrepClientAddress(match.billing_address.trim());
                      setAddressAutoFilled(true);
                    }
                  }}
                  placeholder="Nom du client (ex: HELVETIA)"
                  className="w-full text-xs rounded-lg border-slate-300 bg-slate-50 focus:bg-white p-1.5 border font-bold text-slate-900"
                />
                <datalist id="billing-saved-clients-list">
                  {savedClients.map((c) => (
                    <option key={c.id} value={c.name} />
                  ))}
                </datalist>
                <textarea
                  rows={2}
                  value={prepClientAddress}
                  onChange={(e) => {
                    setPrepClientAddress(e.target.value);
                    setAddressAutoFilled(false);
                  }}
                  placeholder={"25 Quai Lamandé\n76600 LE HAVRE"}
                  className="w-full text-xs rounded-lg border-slate-300 bg-slate-50 focus:bg-white p-1.5 border text-slate-800 leading-snug"
                />
                {addressAutoFilled && prepClientAddress.trim() && (
                  <p className="text-[10px] text-emerald-700 font-medium">
                    ✓ Adresse retrouvée automatiquement dans votre carnet client (modifiable si besoin)
                  </p>
                )}
                {!prepClientAddress.trim() && (() => {
                  const dirMatch = savedClients.find(
                    (c) =>
                      c.billing_address?.trim() &&
                      (c.name.trim().toLowerCase() === prepClientName.trim().toLowerCase() ||
                        (prepClientName.trim().length >= 3 && c.name.toLowerCase().includes(prepClientName.trim().toLowerCase())))
                  );
                  return (
                    <div className="flex flex-col gap-1.5 px-2.5 py-2 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 text-[11px]">
                      <div className="flex items-start gap-1.5 font-semibold">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                        <span>Adresse client vide : saisissez l&apos;adresse ci-dessus avant d&apos;éditer la facture (elle sera mémorisée pour ce client).</span>
                      </div>
                      {dirMatch && (
                        <button
                          type="button"
                          onClick={() => {
                            setPrepClientAddress(dirMatch.billing_address.trim());
                            setAddressAutoFilled(true);
                          }}
                          className="self-start px-2 py-1 rounded bg-white border border-amber-300 hover:bg-amber-100 text-[11px] font-bold text-[#0f3854] cursor-pointer"
                        >
                          Remplir l&apos;adresse mémorisée de {dirMatch.name}
                        </button>
                      )}
                    </div>
                  );
                })()}
                {hasMissingPostalCode(prepClientAddress) && (
                  <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-medium">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span>Code postal ou ville manquant(e) dans l&apos;adresse destinataire</span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-slate-700 mb-1">DATE</label>
                  <input
                    type="date"
                    value={prepDate}
                    onChange={(e) => setPrepDate(e.target.value)}
                    className="w-full text-xs rounded-lg border-slate-300 bg-white p-1.5 border font-semibold text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-700 mb-1">V/RÉF.</label>
                  <input
                    type="text"
                    value={prepClientRef}
                    onChange={(e) => setPrepClientRef(e.target.value)}
                    placeholder="Réf. client"
                    className="w-full text-xs rounded-lg border-slate-300 bg-white p-1.5 border font-mono text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-700 mb-1">N/RÉF.</label>
                  <input
                    type="text"
                    value={prepOurRef}
                    onChange={(e) => setPrepOurRef(e.target.value)}
                    placeholder="VP2026..."
                    className="w-full text-xs rounded-lg border-slate-300 bg-white p-1.5 border font-mono font-bold text-[#0f3854]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  AFFAIRE (imprimée sur Word &amp; PDF)
                </label>
                <input
                  type="text"
                  value={caseTitle}
                  onChange={(e) => setCaseTitle(e.target.value)}
                  placeholder="ex: EUROPORTE - Incident moteur DE 18 5028-2249 le 13/04/2026"
                  className="w-full text-xs rounded-lg border-slate-300 bg-white p-2 border font-semibold text-slate-900"
                />
                <span className="block text-[10px] text-slate-500 mt-1">
                  ✓ Pré-rempli automatiquement (Assuré/Client – Sujet – Date sinistre), modifiable si besoin
                </span>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  OBJET DE LA FACTURE (imprimé sur le Word)
                </label>
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  className="w-full text-xs rounded-lg border-slate-300 bg-white p-2 border font-semibold text-slate-900"
                />
                <span className="block text-[10px] text-slate-500 mt-1">
                  {missionDetail?.last_invoice_date
                    ? `✓ Pré-rempli automatiquement depuis la dernière facture du ${missionDetail.last_invoice_date.split('-').reverse().join('/')}`
                    : `✓ 1ère facture sur ce dossier : pré-rempli depuis la date d'ouverture`}
                </span>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Acompte à déduire (€)</label>
                <input
                  type="text"
                  value={advanceAmount}
                  onChange={(e) => setAdvanceAmount(e.target.value)}
                  placeholder="0.00"
                  className="w-full text-xs rounded-lg border-slate-300 bg-white p-2 border"
                />
              </div>

              {/* Co-assurance & Répartition multi-payeurs */}
              <div className="pt-2 border-t border-slate-200 space-y-2">
                <label className="flex items-center space-x-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enableCoInsurance}
                    onChange={(e) => setEnableCoInsurance(e.target.checked)}
                    className="rounded border-slate-300 text-[#0f3854] focus:ring-[#0f3854] w-3.5 h-3.5"
                  />
                  <span className="text-[11px] font-bold text-slate-700">
                    Co-assurance / Répartition multi-payeurs
                  </span>
                </label>

                {enableCoInsurance && (
                  <div className="p-3 bg-white rounded-xl border border-sky-200 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between text-[11px] text-slate-500">
                      <span className="font-semibold text-slate-700">Compagnies co-assureurs :</span>
                      <button
                        type="button"
                        onClick={() => setCoInsurers(prev => [...prev, { name: '', percentage: 0, ref: '' }])}
                        className="text-[#0f3854] font-bold hover:underline"
                      >
                        + Ajouter un co-assureur
                      </button>
                    </div>

                    {coInsurers.map((co, idx) => (
                      <div key={idx} className="grid grid-cols-12 gap-1.5 items-center">
                        <input
                          type="text"
                          placeholder="Nom (ex: HELVETIA)"
                          value={co.name || ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setCoInsurers(prev => prev.map((item, i) => i === idx ? { ...item, name: val } : item));
                          }}
                          className="col-span-5 p-1.5 text-xs border border-slate-300 rounded bg-slate-50 font-semibold"
                        />
                        <div className="col-span-3 flex items-center space-x-0.5">
                          <input
                            type="number"
                            min="0"
                            max="100"
                            placeholder="%"
                            value={co.percentage !== undefined && co.percentage !== null ? co.percentage : ''}
                            onChange={(e) => {
                              const val = parseFloat(e.target.value) || 0;
                              setCoInsurers(prev => prev.map((item, i) => i === idx ? { ...item, percentage: val } : item));
                            }}
                            className="w-full p-1.5 text-xs border border-slate-300 rounded bg-slate-50 text-right font-bold"
                          />
                          <span className="text-[10px] text-slate-500 font-bold">%</span>
                        </div>
                        <input
                          type="text"
                          placeholder="Réf"
                          value={co.ref || ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setCoInsurers(prev => prev.map((item, i) => i === idx ? { ...item, ref: val } : item));
                          }}
                          className="col-span-3 p-1.5 text-xs border border-slate-300 rounded bg-slate-50 font-mono text-[10px]"
                        />
                        <button
                          type="button"
                          onClick={() => setCoInsurers(prev => prev.filter((_, i) => i !== idx))}
                          className="col-span-1 text-slate-400 hover:text-rose-600 text-center font-bold"
                          title="Supprimer"
                        >
                          ×
                        </button>
                      </div>
                    ))}

                    <div className="pt-1.5 border-t border-slate-100 flex items-center justify-between text-[11px]">
                      <span className="text-slate-500">Total quotes-parts :</span>
                      <span className={`font-bold ${coInsurers.reduce((s, c) => s + (Number(c.percentage) || 0), 0) === 100 ? 'text-emerald-700' : 'text-amber-700'}`}>
                        {coInsurers.reduce((s, c) => s + (Number(c.percentage) || 0), 0)} %
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Totals summary breakdown */}
              <div className="pt-3 border-t border-slate-200 space-y-1.5 text-xs">
                {!prepLinesCustomized ? (
                  <>
                    <div className="flex justify-between text-slate-600">
                      <span>Total Honoraires HT :</span>
                      <span className="font-semibold text-slate-800">{totalHTActivities.toFixed(2).replace('.', ',')} €</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>Total Frais HT :</span>
                      <span className="font-semibold text-slate-800">{totalHTExpenses.toFixed(2).replace('.', ',')} €</span>
                    </div>
                  </>
                ) : (
                  <div className="flex justify-between text-sky-700 text-[11px]">
                    <span>Lignes personnalisées :</span>
                    <span className="font-semibold">{prepLines.length} ligne{prepLines.length > 1 ? 's' : ''}</span>
                  </div>
                )}
                <div className="flex justify-between text-slate-900 font-bold pt-1 border-t border-slate-200">
                  <span>Total HT :</span>
                  <span>{calculatedHT.toFixed(2).replace('.', ',')} €</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>Total TVA ({Math.round(missionVatRate * 100)}%) :</span>
                  <span>{calculatedTVA.toFixed(2).replace('.', ',')} €</span>
                </div>
                <div className="flex justify-between text-slate-900 font-bold">
                  <span>Total TTC :</span>
                  <span>{calculatedTTC.toFixed(2).replace('.', ',')} €</span>
                </div>
                {parsedAdvance > 0 && (
                  <div className="flex justify-between text-rose-600">
                    <span>Acompte :</span>
                    <span>- {parsedAdvance.toFixed(2).replace('.', ',')} €</span>
                  </div>
                )}
                <div className="flex justify-between text-[#0f3854] font-extrabold text-sm pt-2 border-t border-slate-300">
                  <span>Net à payer :</span>
                  <span>{calculatedNetPayable.toFixed(2).replace('.', ',')} €</span>
                </div>
              </div>
            </div>

            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={() => handlePrepareInvoice(true)}
                disabled={prepBusyMode !== null || (selectedActivities.length === 0 && selectedExpenses.length === 0 && prepLines.length === 0)}
                className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white rounded-lg text-xs font-bold shadow-xs transition-colors flex items-center justify-center space-x-1.5 cursor-pointer"
              >
                <Check className="w-4 h-4" />
                <span>
                  {prepBusyMode === 'emit'
                    ? 'Émission en cours…'
                    : 'Émettre la facture (PDF / Word)'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => handlePrepareInvoice(false)}
                disabled={prepBusyMode !== null || (selectedActivities.length === 0 && selectedExpenses.length === 0 && prepLines.length === 0)}
                className="w-full py-2 bg-white hover:bg-slate-100 disabled:bg-slate-100 disabled:text-slate-400 text-[#0f3854] border border-slate-300 rounded-lg text-xs font-semibold transition-colors flex items-center justify-center space-x-1.5 cursor-pointer"
              >
                <Receipt className="w-3.5 h-3.5" />
                <span>
                  {prepBusyMode === 'draft'
                    ? 'Préparation…'
                    : 'Enregistrer en brouillon (à relire avant émission)'}
                </span>
              </button>

              {/* Proforma hors numérotation, hors registre et hors compta */}
              <div className="pt-2 border-t border-slate-200 space-y-1.5">
                <span className="block text-[10px] font-bold uppercase tracking-wide text-slate-500 text-center">
                  Proforma (hors registre &amp; hors comptabilité)
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleExportProforma('docx')}
                    disabled={proformaBusy !== null || prepLines.length === 0}
                    className="py-1.5 px-2 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50 text-indigo-800 border border-indigo-200 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 transition-colors cursor-pointer"
                    title="Télécharger une facture PROFORMA Word sans numéroter ni comptabiliser"
                  >
                    <Download className="w-3 h-3" />
                    <span>{proformaBusy === 'docx' ? 'Génération…' : 'Proforma Word'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportProforma('pdf')}
                    disabled={proformaBusy !== null || prepLines.length === 0}
                    className="py-1.5 px-2 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50 text-indigo-800 border border-indigo-200 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 transition-colors cursor-pointer"
                    title="Télécharger une facture PROFORMA PDF sans numéroter ni comptabiliser"
                  >
                    <FileText className="w-3 h-3" />
                    <span>{proformaBusy === 'pdf' ? 'Génération…' : 'Proforma PDF'}</span>
                  </button>
                </div>
              </div>

              <p className="text-[11px] text-slate-500 text-center leading-snug">
                <strong>Émettre</strong> génère <code className="font-mono">Facture_{nextGlobalInvoiceNumber}</code> (comptabilisée uniquement à l&apos;encaissement). La <strong>Proforma</strong> ne consomme aucun numéro.
              </p>
            </div>
          </div>
        </div>
        )}
      </div>

      {/* 2. REGISTRE DES FACTURES EMISES & SUIVI */}
      <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-2xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <div className="flex items-center space-x-2">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wide">
                Registre des notes d'honoraires ({displayedInvoices.length})
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Export PDF et Word (.docx), ajustement avant émission et suivi des encaissements.
            </p>
          </div>

          {/* Filtres & Recherche de factures : Loupe + Sélecteur par dossier */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Loupe de recherche de facture */}
            <div className="relative flex-1 sm:flex-initial">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={invoiceSearchQuery}
                onChange={(e) => setInvoiceSearchQuery(e.target.value)}
                placeholder="Rechercher facture (n°, client, objet)..."
                className="text-xs rounded-xl border-slate-300 pl-8 pr-7 py-1.5 bg-slate-50 border focus:bg-white focus:border-[#0f3854] w-full sm:w-56 shadow-2xs"
              />
              {invoiceSearchQuery && (
                <button
                  type="button"
                  onClick={() => setInvoiceSearchQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs font-bold p-0.5 cursor-pointer"
                  title="Effacer la recherche"
                >
                  ×
                </button>
              )}
            </div>

            {/* Boutons rapides : Impayées > 4 mois + Toutes les factures vs Dossier actif + Menu déroulant */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(overdue4MonthsCount > 0 || overdueOnly) && (
                <button
                  type="button"
                  onClick={() => {
                    setOverdueOnly((v) => !v);
                    setVisibleLimit(100);
                  }}
                  className={`px-2.5 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                    overdueOnly
                      ? 'bg-rose-600 text-white border-rose-600 shadow-2xs'
                      : 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                  }`}
                  title="Afficher uniquement les factures impayées ou partielles émises depuis plus de 4 mois (toutes années)"
                >
                  Impayées &gt; 4 mois ({overdue4MonthsCount})
                </button>
              )}
              {currentMissionCode && (
                <button
                  type="button"
                  onClick={() =>
                    setRegisterFilter(registerFilter === currentMissionCode ? 'all' : currentMissionCode)
                  }
                  className={`px-2.5 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                    registerFilter === currentMissionCode
                      ? 'bg-[#0f3854] text-white border-[#0f3854]'
                      : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  {registerFilter === currentMissionCode
                    ? `Filtre actif : ${currentMissionCode} (${missionInvoicesCount}) — Voir tout`
                    : `Filtrer sur ${currentMissionCode} (${missionInvoicesCount})`}
                </button>
              )}
              <select
                value={yearFilter}
                onChange={(e) => {
                  setYearFilter(e.target.value);
                  setVisibleLimit(100);
                }}
                className="text-xs rounded-xl border-slate-300 shadow-2xs focus:border-[#0f3854] py-1.5 px-3 bg-white border font-semibold text-slate-800 cursor-pointer"
                title="Filtrer les factures par année"
              >
                <option value="all">Toutes années ({invoices.length})</option>
                {availableYears.map((yr) => (
                  <option key={yr} value={yr}>
                    Année {yr} ({invoices.filter((i) => String(i.invoice_number || i.date || '').startsWith(yr)).length})
                  </option>
                ))}
              </select>
              <select
                value={registerFilter}
                onChange={(e) => {
                  setRegisterFilter(e.target.value);
                  setVisibleLimit(100);
                }}
                className="text-xs rounded-xl border-slate-300 shadow-2xs focus:border-[#0f3854] py-1.5 px-3 bg-white border font-semibold text-slate-800 cursor-pointer"
                title="Filtrer les factures par dossier"
              >
                <option value="all">Toutes les factures du cabinet ({invoices.length})</option>
                {missionsWithInvoices.map(([code, count]) => (
                  <option key={code} value={code}>
                    Dossier {code} ({count} facture{count > 1 ? 's' : ''})
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {actionFeedback && (
          <div className={`p-3 rounded-lg text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
            actionFeedback.type === 'success'
              ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border border-rose-200 text-rose-700'
          }`}>
            <div className="flex items-center space-x-2">
              {actionFeedback.type === 'success' ? (
                <Check className="w-4 h-4 shrink-0 text-emerald-600" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
              )}
              <span>{actionFeedback.message}</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {actionFeedback.invoice && (
                <>
                  <button
                    type="button"
                    onClick={() => handleDownloadInvoicePdf(actionFeedback.invoice!)}
                    className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold cursor-pointer"
                  >
                    <FileText className="w-3 h-3" />
                    <span>Télécharger PDF</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownloadInvoiceDocx(actionFeedback.invoice!)}
                    className="inline-flex items-center space-x-1 px-2 py-1 rounded-md bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 text-[11px] font-semibold cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    <span>Word</span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setActionFeedback(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                title="Fermer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {displayedInvoices.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400 space-y-2">
            <p>Aucune facture enregistrée{registerFilter !== 'all' ? ` pour le dossier ${registerFilter}` : ''}.</p>
            {registerFilter !== 'all' && (
              <button
                type="button"
                onClick={() => setRegisterFilter('all')}
                className="text-[#0f3854] font-semibold hover:underline"
              >
                Afficher toutes les factures ({invoices.length})
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 bg-slate-50/50">
                  <th className="py-2.5 px-3 font-semibold">N° Global</th>
                  <th className="py-2.5 px-3 font-semibold">Date & Heure d'émission</th>
                  <th className="py-2.5 px-3 font-semibold">Dossier</th>
                  <th className="py-2.5 px-3 font-semibold">Client Assureur</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Montant HT</th>
                  <th className="py-2.5 px-3 font-semibold text-right">TVA</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Net à payer</th>
                  <th className="py-2.5 px-3 font-semibold text-center">Statut</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paginatedInvoices.map((inv) => {
                  const isDraft = inv.status === 'brouillon';
                  const isPaid = inv.status === 'regle';
                  const isPartial = inv.status === 'regle_partiel';
                  const isCancelled = inv.status === 'annule';
                  const isOverdue4m = isInvoiceOverdue4Months(inv);
                  const timePart =
                    inv.created_at && inv.created_at.includes('T')
                      ? inv.created_at.split('T')[1]?.slice(0, 5)
                      : null;

                  return (
                    <tr key={inv.id} className="hover:bg-slate-50/50">
                      <td className="py-2.5 px-3 font-bold text-[#0f3854] font-mono">
                        {inv.invoice_number}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                        <span>{inv.date.split('-').reverse().join('/')}</span>
                        {timePart && (
                          <span className="text-[10px] text-slate-400 ml-1.5 font-mono">
                            {timePart}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 font-medium text-slate-800">
                        {onNavigateToMission ? (
                          <button
                            type="button"
                            onClick={() => onNavigateToMission(inv.mission_code)}
                            className="text-[#0f3854] hover:underline font-bold text-left cursor-pointer inline-flex items-center space-x-1"
                            title={`Consulter le dossier ${inv.mission_code}`}
                          >
                            <span>{inv.mission_code}</span>
                            <CornerDownRight className="w-3 h-3 text-slate-400" />
                          </button>
                        ) : (
                          inv.mission_code
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-slate-700">
                        <div className="font-medium">{inv.client_name}</div>
                        {inv.split_details && (
                          <span className="inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 mt-0.5">
                            Co-assurance
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-700">
                        {inv.total_ht.toFixed(2).replace('.', ',')} €
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-500">
                        {inv.vat_amount.toFixed(2).replace('.', ',')} €
                        {typeof inv.vat_rate === 'number' && Math.abs(inv.vat_rate - 0.2) > 0.001 && (
                          <span className="ml-1 text-[10px] font-mono text-slate-400">
                            ({Math.round(inv.vat_rate * 100)}%)
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-bold text-slate-900">
                        {inv.net_payable.toFixed(2).replace('.', ',')} €
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        {isDraft ? (
                          <span className="bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full text-[10px] font-bold">Brouillon</span>
                        ) : isPaid ? (
                          <div className="inline-flex flex-col items-center">
                            <span className="bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full text-[10px] font-bold">Encaissée</span>
                            {inv.payment_date && (
                              <span className="text-[10px] text-emerald-700 mt-0.5 font-mono">
                                {inv.payment_date.split('-').reverse().join('/')}
                              </span>
                            )}
                          </div>
                        ) : isPartial ? (
                          <div className="inline-flex flex-col items-center">
                            <span
                              className="bg-amber-100 text-amber-900 px-2 py-0.5 rounded-full text-[10px] font-bold"
                              title={
                                (inv.payments || []).length > 0
                                  ? `Encaissements : ${(inv.payments || [])
                                      .map((p) => `${p.date.split('-').reverse().join('/')} ${p.party} (${Number(p.amount_ttc).toFixed(2).replace('.', ',')} €)`)
                                      .join(' · ')}`
                                  : undefined
                              }
                            >
                              Partielle ({Number(inv.paid_amount || 0).toFixed(2).replace('.', ',')} / {Number(inv.net_payable || 0).toFixed(2).replace('.', ',')} €)
                            </span>
                            <span className="text-[10px] text-amber-800 font-semibold mt-0.5">
                              Reste : {Math.max(0, Number(inv.net_payable || 0) - Number(inv.paid_amount || 0)).toFixed(2).replace('.', ',')} €
                            </span>
                            {isOverdue4m && (
                              <span className="mt-0.5 bg-rose-100 text-rose-800 border border-rose-200 px-1.5 py-0.2 rounded-full text-[9px] font-bold">
                                &gt; 4 mois
                              </span>
                            )}
                            {inv.payment_date && (
                              <span className="text-[10px] text-amber-700 mt-0.5 font-mono">
                                Dernier : {inv.payment_date.split('-').reverse().join('/')}
                              </span>
                            )}
                          </div>
                        ) : isCancelled ? (
                          <span className="bg-rose-100 text-rose-800 px-2 py-0.5 rounded-full text-[10px] font-bold">Annulé / Avoir</span>
                        ) : (
                          <div className="inline-flex flex-col items-center">
                            <span className="bg-sky-100 text-sky-800 px-2 py-0.5 rounded-full text-[10px] font-bold">Émis (En attente)</span>
                            {isOverdue4m && (
                              <span className="mt-0.5 bg-rose-100 text-rose-800 border border-rose-200 px-1.5 py-0.2 rounded-full text-[9px] font-bold">
                                &gt; 4 mois
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right space-x-1 whitespace-nowrap">
                        {/* Word DOCX & PDF buttons always available (even on Drafts!) */}
                        <button
                          type="button"
                          onClick={() => handleDownloadInvoiceDocx(inv)}
                          title="Télécharger la Note d'honoraires Word (.docx) au format officiel"
                          className="inline-flex items-center space-x-1 px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-[11px] font-semibold transition-colors cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          <span>DOCX</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownloadInvoicePdf(inv)}
                          title="Télécharger la Note d'honoraires PDF (.pdf) prête à envoyer"
                          className="inline-flex items-center space-x-1 px-2 py-1 bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200/80 rounded text-[11px] font-semibold transition-colors cursor-pointer"
                        >
                          <FileText className="w-3 h-3" />
                          <span>PDF</span>
                        </button>

                        {!isCancelled && (
                          <button
                            type="button"
                            onClick={() => openEditInvoiceModal(inv)}
                            title="Ajuster les coordonnées, références, lignes ou montants de cette facture"
                            className="inline-flex items-center space-x-1 px-2 py-1 bg-sky-50 hover:bg-sky-100 text-[#0f3854] rounded text-[11px] font-medium transition-colors cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3" />
                            <span>Modifier</span>
                          </button>
                        )}

                        {isDraft ? (
                          <>
                            <button
                              onClick={() => handleEmitInvoice(inv.id)}
                              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-[11px] font-semibold transition-colors cursor-pointer"
                            >
                              Émettre
                            </button>
                            {confirmCancelInvoiceId === inv.id ? (
                              <span className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded px-1.5 py-0.5">
                                <button
                                  type="button"
                                  onClick={() => handleCancelInvoice(inv.id)}
                                  className="px-2 py-0.5 bg-rose-600 hover:bg-rose-700 text-white rounded text-[10px] font-bold cursor-pointer"
                                >
                                  Confirmer
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmCancelInvoiceId(null)}
                                  className="px-1.5 py-0.5 bg-white hover:bg-slate-100 text-slate-600 rounded text-[10px] font-semibold cursor-pointer"
                                >
                                  Non
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmCancelInvoiceId(inv.id)}
                                title="Supprimer ce brouillon et libérer les pointages/frais inclus (aucun pointage n'est supprimé)"
                                className="inline-flex items-center space-x-1 px-2 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded text-[11px] font-semibold transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>Supprimer</span>
                              </button>
                            )}
                          </>
                        ) : (
                          <>
                            {!isPaid && !isCancelled && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openPaymentModal(inv)}
                                  className="px-2 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200/70 rounded text-[11px] font-semibold transition-colors cursor-pointer"
                                >
                                  {isPartial ? 'Encaisser solde' : 'Encaissée'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openRelanceModal(inv)}
                                  title="Préparer et ouvrir le mail de relance dans Apple Mail"
                                  className={`inline-flex items-center space-x-1 px-2 py-1 rounded text-[11px] font-semibold border transition-colors cursor-pointer ${
                                    isOverdue4m
                                      ? 'bg-rose-600 hover:bg-rose-700 text-white border-rose-700'
                                      : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border-indigo-200'
                                  }`}
                                >
                                  <Mail className="w-3 h-3" />
                                  <span>Relancer</span>
                                </button>
                              </>
                            )}

                            {!isCancelled && (
                              <button
                                type="button"
                                onClick={() => setCreditNoteModalInvoice(inv)}
                                title="Émettre un avoir pour rectifier"
                                className="px-2 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded text-[11px] transition-colors cursor-pointer"
                              >
                                Avoir
                              </button>
                            )}

                            {confirmDeleteInvoiceId === inv.id ? (
                              <span className="inline-flex flex-wrap items-center gap-1.5 bg-rose-50 border border-rose-300 rounded-lg px-2 py-1 text-[10px]">
                                <label className="inline-flex items-center gap-1 text-rose-900 font-medium cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={deleteReleaseItems}
                                    onChange={(e) => setDeleteReleaseItems(e.target.checked)}
                                    className="rounded border-rose-300 text-rose-600 w-3 h-3"
                                  />
                                  <span>Libérer heures</span>
                                </label>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteInvoice(inv.id)}
                                  className="px-2 py-0.5 bg-rose-600 hover:bg-rose-700 text-white rounded font-bold cursor-pointer"
                                >
                                  Supprimer
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmDeleteInvoiceId(null);
                                    setDeleteReleaseItems(true);
                                  }}
                                  className="px-1.5 py-0.5 bg-white hover:bg-slate-100 text-slate-600 rounded font-semibold cursor-pointer"
                                >
                                  Non
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteInvoiceId(inv.id);
                                  setDeleteReleaseItems(true);
                                }}
                                title={`Supprimer la facture ${inv.invoice_number} (ex: erreur de création)`}
                                className="inline-flex items-center p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {displayedInvoices.length > paginatedInvoices.length && (
              <div className="flex items-center justify-between px-4 py-3 bg-slate-50 border-t border-slate-200 text-xs text-slate-600">
                <span>
                  Affichage de <strong>{paginatedInvoices.length}</strong> sur <strong>{displayedInvoices.length}</strong> factures
                </span>
                <button
                  type="button"
                  onClick={() => setVisibleLimit((v) => v + 150)}
                  className="px-3 py-1.5 rounded-lg bg-[#0f3854] text-white font-semibold hover:bg-[#164b70] transition-colors cursor-pointer"
                >
                  Afficher 150 factures supplémentaires
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Modal d'édition directe de l'adresse, de l'objet et des lignes d'une facture */}
      <EditInvoiceModal
        invoice={editingInvoice}
        onClose={() => setEditingInvoice(null)}
        onSave={handleSaveEditedInvoice}
      />

      {/* Payment Recording Modal (with full payment history, unpaid split chips & automatic Partiel -> Réglé) */}
      {paymentModalInvoice && (() => {
        const netTotal = Number(paymentModalInvoice.net_payable || paymentModalInvoice.total_ttc || 0);
        const alreadyPaid = Number(paymentModalInvoice.paid_amount || 0);
        const remainingBefore = Math.round(Math.max(0, netTotal - alreadyPaid) * 100) / 100;
        const enteredAmt = parseFloat(paymentAmount.replace(/\s+/g, '').replace(',', '.')) || 0;
        const projectedTotal = Math.round((alreadyPaid + enteredAmt) * 100) / 100;
        const willBeFullyPaid = projectedTotal >= netTotal - 0.02;
        const projectedRemaining = Math.round(Math.max(0, netTotal - projectedTotal) * 100) / 100;
        const priorPayments = paymentModalInvoice.payments || [];
        const splits = Array.isArray(paymentModalInvoice.split_details) ? paymentModalInvoice.split_details : [];

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs overflow-y-auto">
            <div className="bg-white rounded-xl shadow-xl w-full max-w-lg p-6 border border-slate-200 space-y-4 text-xs max-h-[92vh] overflow-y-auto">
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <div>
                  <h3 className="font-bold text-slate-900 text-sm">
                    Enregistrer un encaissement — Facture {paymentModalInvoice.invoice_number}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    {paymentModalInvoice.mission_code} · {paymentModalInvoice.client_name} · Net TTC :{' '}
                    <strong>{netTotal.toFixed(2).replace('.', ',')} €</strong>
                  </p>
                </div>
                <button onClick={() => setPaymentModalInvoice(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Historique des encaissements déjà enregistrés */}
              {(alreadyPaid > 0 || priorPayments.length > 0) && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-700 uppercase text-[10px] tracking-wide">
                      Historique des encaissements reçus
                    </span>
                    <span className="font-bold text-amber-800">
                      Reste à encaisser : {remainingBefore.toFixed(2).replace('.', ',')} €
                    </span>
                  </div>
                  {priorPayments.length > 0 ? (
                    <div className="space-y-1">
                      {priorPayments.map((p) => (
                        <div key={p.id} className="flex items-center justify-between bg-white px-2.5 py-1.5 rounded-lg border border-slate-200/80 text-[11px]">
                          <div>
                            <span className="font-mono text-slate-500 mr-2">
                              {p.date ? p.date.split('-').reverse().join('/') : '—'}
                            </span>
                            <span className="font-semibold text-slate-800">{p.party}</span>
                          </div>
                          <span className="font-bold text-emerald-700">
                            + {Number(p.amount_ttc).toFixed(2).replace('.', ',')} €
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-600">
                      Déjà encaissé : <strong>{alreadyPaid.toFixed(2).replace('.', ',')} €</strong>
                      {paymentModalInvoice.payment_date && (
                        <> (dernier virement le {paymentModalInvoice.payment_date.split('-').reverse().join('/')})</>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Parts multi-payeurs / co-assurance ou répartition HT/TVA (ex: TT club + BAI RAIL) */}
              {splits.length > 0 && (
                <div className="p-3 bg-indigo-50/70 border border-indigo-200 rounded-xl space-y-2">
                  <span className="font-bold text-indigo-900 uppercase text-[10px] tracking-wide block">
                    Répartition des payeurs (cliquez sur une part restante pour pré-remplir)
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {splits.map((sp, idx) => {
                      const spName = sp.payer_name || sp.name || `Payeur ${idx + 1}`;
                      const spAmt = Number(sp.amount_ttc ?? sp.net_payable ?? 0);
                      const isSelected = paymentSplitIndex === idx;
                      return (
                        <button
                          key={idx}
                          type="button"
                          disabled={Boolean(sp.paid)}
                          onClick={() => {
                            setPaymentSplitIndex(idx);
                            setPaymentPayerName(spName);
                            setPaymentAmount(String(Math.round(spAmt * 100) / 100));
                          }}
                          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition-all text-left ${
                            sp.paid
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 line-through opacity-75 cursor-default'
                              : isSelected
                              ? 'bg-[#0f3854] text-white border-[#0f3854] shadow-xs cursor-pointer'
                              : 'bg-white text-indigo-900 border-indigo-200 hover:border-indigo-400 cursor-pointer'
                          }`}
                        >
                          <span>{spName} : {spAmt.toFixed(2).replace('.', ',')} €</span>
                          {sp.paid && sp.paid_date && (
                            <span className="ml-1 text-[10px]">
                              (encaissé {String(sp.paid_date).split('-').reverse().join('/')})
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <form onSubmit={handleRecordPayment} className="space-y-3">
                {paymentModalError && (
                  <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-[11px] flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{paymentModalError}</span>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-600 mb-1 font-medium">Date d&apos;encaissement (crédit) *</label>
                    <input
                      type="date"
                      value={paymentDate}
                      onChange={(e) => setPaymentDate(e.target.value)}
                      required
                      className="w-full rounded-md border-slate-300 p-2 border bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1 font-medium">Mode d&apos;encaissement</label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value)}
                      className="w-full rounded-md border-slate-300 p-2 border bg-white"
                    >
                      <option value="Virement">Virement bancaire</option>
                      <option value="Chèque">Chèque</option>
                      <option value="Autre">Autre</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-600 mb-1 font-medium">Montant reçu sur cet encaissement (€) *</label>
                    <input
                      type="text"
                      value={paymentAmount}
                      onChange={(e) => {
                        setPaymentAmount(e.target.value);
                        setPaymentSplitIndex(undefined);
                      }}
                      required
                      className="w-full rounded-md border-slate-300 p-2 border bg-white font-bold text-[#0f3854]"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1 font-medium">Payeur / Tiers (pour la compta)</label>
                    <input
                      type="text"
                      value={paymentPayerName}
                      onChange={(e) => setPaymentPayerName(e.target.value)}
                      placeholder={paymentModalInvoice.client_name}
                      className="w-full rounded-md border-slate-300 p-2 border bg-white"
                    />
                  </div>
                </div>

                {/* Aperçu immédiat du statut résultant + intégration au package comptable */}
                <div
                  className={`p-3 rounded-xl border text-[11px] space-y-1 ${
                    willBeFullyPaid
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  <div className="font-bold">
                    {willBeFullyPaid
                      ? `✓ Cumul encaissé : ${projectedTotal.toFixed(2).replace('.', ',')} / ${netTotal.toFixed(2).replace('.', ',')} € → la facture passera automatiquement en « Encaissée »`
                      : `⏳ Cumul encaissé : ${projectedTotal.toFixed(2).replace('.', ',')} / ${netTotal.toFixed(2).replace('.', ',')} € → restera en « Partielle » (solde restant : ${projectedRemaining.toFixed(2).replace('.', ',')} €)`}
                  </div>
                  <div className="text-[10px] opacity-85">
                    L&apos;encaissement et le PDF de la facture seront ajoutés automatiquement au package comptable du mois <strong>{paymentDate.slice(0, 7)}</strong>.
                  </div>
                </div>

                <div className="flex justify-end space-x-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setPaymentModalInvoice(null)}
                    className="px-3 py-1.5 border border-slate-300 rounded text-slate-600 cursor-pointer"
                  >
                    Annuler
                  </button>
                  <button
                    type="submit"
                    disabled={paymentSaving}
                    className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-semibold rounded cursor-pointer"
                  >
                    {paymentSaving
                      ? 'Enregistrement…'
                      : (willBeFullyPaid ? 'Valider & passer en Encaissée' : 'Enregistrer cet encaissement')}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* Relance par e-mail (Apple Mail / OVH) Modal */}
      {relanceModalInvoice && (() => {
        const cleanRecipients = relanceTo
          .split(/[,;\s]+/)
          .map((s) => s.trim())
          .filter(Boolean)
          .map((addr) => encodeURIComponent(addr).replace(/%40/g, '@'))
          .join(',');
        const mailtoHref = `mailto:${cleanRecipients}?subject=${encodeURIComponent(relanceSubject)}&body=${encodeURIComponent(relanceBody)}`;
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs">
            <div className="bg-white rounded-xl shadow-xl w-full max-w-lg p-6 border border-slate-200 space-y-4 text-xs max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <div>
                  <h3 className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                    <Mail className="w-4 h-4 text-[#0f3854]" />
                    <span>Relance facture {relanceModalInvoice.invoice_number}</span>
                  </h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {relanceModalInvoice.mission_code} · {relanceModalInvoice.client_name} · Ouvrira votre app Mail (OVH) sur Mac
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setRelanceModalInvoice(null)}
                  className="text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-slate-600 mb-1 font-medium">
                    Destinataire (e-mail client)
                  </label>
                  <input
                    type="text"
                    value={relanceTo}
                    onChange={(e) => setRelanceTo(e.target.value)}
                    placeholder="ex: compta@compagnie.fr (modifiable aussi dans Mail)"
                    className="w-full rounded-md border-slate-300 p-2 border bg-white text-slate-900"
                  />
                  {!relanceTo.trim() && (
                    <span className="block text-[10px] text-slate-400 mt-1">
                      Aucune adresse e-mail enregistrée sur ce dossier — vous pouvez la saisir ici ou directement dans Apple Mail.
                    </span>
                  )}
                </div>

                <div>
                  <label className="block text-slate-600 mb-1 font-medium">Objet du mail</label>
                  <input
                    type="text"
                    value={relanceSubject}
                    onChange={(e) => setRelanceSubject(e.target.value)}
                    className="w-full rounded-md border-slate-300 p-2 border bg-white font-semibold text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-slate-600 mb-1 font-medium">Message (pré-rempli avec vos montants &amp; références)</label>
                  <textarea
                    rows={10}
                    value={relanceBody}
                    onChange={(e) => setRelanceBody(e.target.value)}
                    className="w-full rounded-md border-slate-300 p-2.5 border bg-white text-slate-800 leading-relaxed font-sans"
                  />
                </div>

                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600 flex items-center justify-between gap-2">
                  <span>Besoin de joindre la facture dans Mail ?</span>
                  <button
                    type="button"
                    onClick={() => handleDownloadInvoicePdf(relanceModalInvoice)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 font-semibold cursor-pointer shrink-0"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>Télécharger le PDF</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(`${relanceSubject}\n\n${relanceBody}`);
                        setRelanceCopied(true);
                        setTimeout(() => setRelanceCopied(false), 2500);
                      } catch {
                        setRelanceCopied(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>{relanceCopied ? 'Texte copié ✓' : 'Copier le texte'}</span>
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setRelanceModalInvoice(null)}
                      className="px-3 py-1.5 border border-slate-300 rounded-lg text-slate-600 cursor-pointer"
                    >
                      Fermer
                    </button>
                    <a
                      href={mailtoHref}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#0f3854] hover:bg-[#16496d] text-white font-bold shadow-2xs transition-colors"
                    >
                      <Mail className="w-3.5 h-3.5" />
                      <span>Ouvrir dans Mail</span>
                    </a>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Credit Note (Avoir) Modal */}
      {creditNoteModalInvoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md p-6 border border-slate-200 space-y-4 text-xs">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <h3 className="font-bold text-slate-900 text-sm">
                Émettre un avoir sur la facture {creditNoteModalInvoice.invoice_number}
              </h3>
              <button onClick={() => setCreditNoteModalInvoice(null)} className="text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-slate-600">
              Un avoir créditeur d'un montant de -{creditNoteModalInvoice.net_payable.toFixed(2).replace('.', ',')} € TTC sera créé sans supprimer la facture d'origine.
            </p>

            <form onSubmit={handleCreateCreditNote} className="space-y-3">
              <div>
                <label className="block text-slate-600 mb-1">Motif de l'avoir *</label>
                <input
                  type="text"
                  value={creditReason}
                  onChange={(e) => setCreditReason(e.target.value)}
                  placeholder="ex: Rectification de répartition entre payeurs ou erreur de libellé"
                  required
                  className="w-full rounded-md border-slate-300 p-2 border bg-white"
                />
              </div>

              <div className="flex justify-end space-x-2 pt-3">
                <button
                  type="button"
                  onClick={() => setCreditNoteModalInvoice(null)}
                  className="px-3 py-1.5 border border-slate-300 rounded text-slate-600"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={creditSaving}
                  className="px-4 py-1.5 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-semibold rounded cursor-pointer"
                >
                  {creditSaving ? 'Création…' : "Confirmer l'avoir"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
