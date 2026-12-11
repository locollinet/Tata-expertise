/**
 * Formatage postal intelligent du bloc destinataire (Client + Adresse) :
 * - Partagé entre le serveur Word (server/docx.ts) et l'aperçu temps réel (EditInvoiceModal.tsx)
 *   pour garantir un rendu 100 % identique.
 * - Respecte les retours à la ligne manuels (\n).
 * - Évite de dupliquer le nom du client en tête d'adresse.
 * - Découpe les adresses saisies sur une seule ligne avec virgules (sauf après un numéro de rue : "32, rue de Prony").
 * - Coupe proprement avant le code postal français (5 chiffres + ville) sans couper au milieu d'une boîte postale
 *   type CS 50123 / BP 40012 / TSA 70001.
 */
export function formatClientAddressLines(clientName: string, rawAddress: string): string[] {
  const cleanClient = String(clientName || '').trim();
  const rawLines = String(rawAddress || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const expanded: string[] = [];
  for (let line of rawLines) {
    // Retire un éventuel préfixe égal au nom du client (ex: "AXA France, 203-205 rue Carnot...")
    if (cleanClient) {
      const escapedClient = cleanClient.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (line.toLowerCase() === cleanClient.toLowerCase()) {
        continue;
      }
      line = line.replace(new RegExp(`^${escapedClient}\\s*[,;—–-]\\s*`, 'i'), '').trim();
      if (!line) continue;
    }

    // Découpe les segments séparés par virgule SAUF après un numéro de rue ("32, rue de Prony")
    const commaParts = line
      .split(
        /,(?!\s*(?:rue\b|avenue\b|av\.|boulevard\b|bd\b|quai\b|place\b|impasse\b|allée\b|allee\b|chemin\b|cours\b|route\b|voie\b|passage\b|square\b|faubourg\b|bis\b|ter\b))/i
      )
      .map((p) => p.trim())
      .filter(Boolean);

    for (const part of commaParts) {
      // 1. Cas d'une boîte postale collée à un code postal (ex: "CS 9139775634 PARIS cedex 13", "BP8002462101 CALAIS", "CS 30 00459 777 – Lille")
      const gluedBoxMatch = part.match(
        /^(.*?(?:\b|(?<=[a-zà-ÿ]))(?:CS|C\.S\.|BP|B\.P\.|TSA)\s*\d{2}\s?\d{3})\s*(\d{2}\s?\d{3}(?:\s*[-–—]\s*|\s+)[A-Za-zÀ-ÿ].*)$/i
      );
      if (gluedBoxMatch) {
        const boxPart = gluedBoxMatch[1].replace(/[\s,;—–\-/]+$/, '').trim();
        const cityPart = gluedBoxMatch[2].replace(/^\s*[-–—/]\s*/, '').trim();
        if (boxPart && cityPart) {
          expanded.push(boxPart);
          expanded.push(cityPart);
          continue;
        }
      }

      // 2. Cas d'un code postal collé directement à la rue (ex: "120-122 rue Réaumur75002 PARIS", "313 Terrasses de l’arche92727 NANTERRE")
      const gluedStreetMatch = part.match(
        /^(.+[A-Za-zÀ-ÿ’.)])(\d{2}\s?\d{3}\s+[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9'’.\-()\s]*)$/
      );
      if (gluedStreetMatch) {
        const streetPart = gluedStreetMatch[1].replace(/[\s,;—–\-/]+$/, '').trim();
        const cityPart = gluedStreetMatch[2].trim();
        const isPostalBoxPrefix = /\b(?:CS|C\.S\.|BP|B\.P\.|TSA)\s*$/i.test(streetPart);
        if (streetPart.length >= 4 && !isPostalBoxPrefix) {
          expanded.push(streetPart);
          expanded.push(cityPart);
          continue;
        }
      }

      // 3. Préfixe gourmand (.+) pour toujours cibler le DERNIER bloc "5 chiffres (avec ou sans espace) + nom de ville"
      // (et ne jamais couper entre CS / BP / TSA et son numéro à 5 chiffres).
      const cpMatch = part.match(
        /^(.+)(?:\s*[-–—/]\s*|\s+)(\d{2}\s?\d{3}\s+[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9'’.\-()\s]*)$/
      );
      if (cpMatch) {
        const streetPart = cpMatch[1].replace(/[\s,;—–\-/]+$/, '').trim();
        const cityPart = cpMatch[2].trim();
        const isPostalBoxPrefix = /\b(?:CS|C\.S\.|BP|B\.P\.|TSA)\s*$/i.test(streetPart);
        if (streetPart.length >= 4 && !/^\d+$/.test(streetPart) && !isPostalBoxPrefix) {
          expanded.push(streetPart);
          expanded.push(cityPart);
          continue;
        }
      }
      expanded.push(part);
    }
  }

  const result: string[] = [];
  if (cleanClient) result.push(cleanClient);
  for (const l of expanded) {
    if (!result.some((existing) => existing.toLowerCase() === l.toLowerCase())) {
      result.push(l);
    }
  }
  return result;
}

/**
 * Détecte si une adresse non vide semble dépourvue de code postal (français à 5 chiffres
 * avec ou sans espace, ou étranger à 4-5 chiffres type L-2453 / 1000 Bruxelles).
 */
export function hasMissingPostalCode(rawAddress: string): boolean {
  const trimmed = String(rawAddress || '').trim();
  if (!trimmed) return false;
  const formatted = formatClientAddressLines('', trimmed).join('\n');
  const hasFrPostal = /\b\d{2}[\s\u00a0]?\d{3}\b/.test(formatted);
  const hasIntlPostal = /\b(?:[A-Z]{1,2}-?)?\d{4,5}\b/.test(formatted);
  return !hasFrPostal && !hasIntlPostal;
}

/**
 * Construit l'intitulé standard de la ligne AFFAIRE sur les notes d'honoraires :
 * "[Nom de l'assuré ou du client] - [Sujet du dossier] le [DD/MM/YYYY]"
 * en évitant tout doublon si le nom de l'assuré ou la date du sinistre est déjà présent dans le titre.
 */
export function buildDefaultInvoiceCaseTitle(mission: {
  title?: string | null;
  insured_party?: string | null;
  insurance_client?: string | null;
  incident_date?: string | null;
}): string {
  const baseTitle = String(mission.title || '').trim();
  const rawInsured = String(mission.insured_party || '').trim();
  const rawClient = String(mission.insurance_client || '').trim();

  const isPlaceholder = (val: string) =>
    !val || val === '-' || val.toLowerCase() === 'n/a' || val.toLowerCase() === '= client' || val.toLowerCase() === 'client';

  const partyName = !isPlaceholder(rawInsured) ? rawInsured : (!isPlaceholder(rawClient) ? rawClient : '');

  let result = baseTitle;
  if (partyName) {
    if (!result) {
      result = partyName;
    } else if (!result.toLowerCase().includes(partyName.toLowerCase())) {
      result = `${partyName} - ${result}`;
    }
  }

  const rawDate = String(mission.incident_date || '').trim();
  let formattedDate = '';
  const isoMatch = rawDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    formattedDate = `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
  } else if (/^\d{2}\/\d{2}\/\d{4}$/.test(rawDate)) {
    formattedDate = rawDate;
  }

  if (formattedDate && result && !result.includes(formattedDate)) {
    result = `${result} le ${formattedDate}`;
  }

  return result;
}

