import { t } from '@lingui/core/macro';
import { formatEuro } from '../../../logic/formatCurrency';
import type { EaOcrAnalysis, EaOcrCandidate, EaOcrStatus } from '../../../logic/useEa';
import { ocrStatusLabel, splitIntoOcrSegments } from './ocrAnalysis';

/**
 * #180: Anzeige der gespeicherten OCR-Analyse.
 *
 * Der erkannte Text wird als React-Textknoten mit statischen Tailwind-Klassen
 * markiert — passende Beträge grün, alle übrigen gelb. Kein `innerHTML`, keine
 * Inline-Styles. Nichts hier ist eine Buchung: die Analyse prüft nur den
 * Entwurf.
 */

const cents = (value: number): string => formatEuro(value / 100);

const statusClass = (status: EaOcrStatus): string => {
    if (status === 'ok') return 'badge badge-success badge-xs';
    if (status === 'deviation') return 'badge badge-warning badge-xs';

    return 'badge badge-ghost badge-xs';
};

/** Der erkannte Text mit markierten Beträgen. */
export function EaOcrText({text, candidates}: {text: string; candidates: EaOcrCandidate[]}) {
    const segments = splitIntoOcrSegments(text, candidates);

    return (
        <span
            data-testid="ea-ocr-text"
            className="mt-1 block max-h-48 overflow-y-auto whitespace-pre-wrap rounded-box bg-base-200 p-2 text-xs"
        >
            {segments.map((segment) => segment.candidate === null
                ? <span key={segment.key}>{segment.text}</span>
                : (
                    <mark
                        key={segment.key}
                        className={segment.candidate.matches_draft
                            ? 'bg-success/25 text-success-content'
                            : 'bg-warning/25 text-warning-content'}
                    >
                        {segment.text}
                    </mark>
                ))}
        </span>
    );
}

interface OcrAnalysisCellProps {
    analysis: EaOcrAnalysis;
    documentId: number;
    /** #180: den erkannten Text mit Markierungen zeigen (SV-Prüfung im Dialog). */
    showText?: boolean;
}

/**
 * Kompakte Anzeige einer Analyse: Badge, gedruckte Belegnummer, Datum, erkannt
 * und erwartet in Euro.
 */
export function OcrAnalysisCell({analysis, documentId, showText = false}: OcrAnalysisCellProps) {
    const externalReceiptNo = analysis.external_receipt_no;
    const documentDate = analysis.date;
    const amountCents = analysis.amount_cents;
    const expectedCents = analysis.expected_amount_cents;
    const recognised = amountCents === null ? null : cents(amountCents);
    const expected = expectedCents === null ? null : cents(expectedCents);
    const details = [
        externalReceiptNo === null ? null : t`Belegnummer im Beleg: ${externalReceiptNo}`,
        documentDate === null ? null : t`Datum: ${documentDate}`,
        recognised === null ? null : t`Erkannt: ${recognised}`,
        expected === null ? null : t`Erwartet: ${expected}`,
    ].filter((part): part is string => part !== null);

    return (
        <span data-testid={`ea-document-ocr-${documentId}`} className="mt-1 block text-xs opacity-70">
            <span className={statusClass(analysis.status)}>{ocrStatusLabel(analysis.status)}</span>
            {details.length > 0 && <span className="mt-1 block">{details.join(' · ')}</span>}
            {analysis.reason !== null && <span className="mt-1 block">{analysis.reason}</span>}
            {showText && typeof analysis.text === 'string' && analysis.text !== '' && (
                <EaOcrText text={analysis.text} candidates={analysis.candidates}/>
            )}
        </span>
    );
}
