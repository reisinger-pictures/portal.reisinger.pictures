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
        // BV-11: no nested scroll box — the dialog scrolls, the text flows.
        <span
            data-testid="ea-ocr-text"
            className="mt-1 block whitespace-pre-wrap rounded-box bg-base-200 p-2 text-xs"
        >
            {segments.map((segment) => segment.candidate === null
                ? <span key={segment.key}>{segment.text}</span>
                : (
                    // BV-11: colour alone is not enough — a solid underline
                    // (match) vs. a wavy underline (deviation) plus a
                    // screen-reader note name the verdict per amount.
                    <mark
                        key={segment.key}
                        data-ocr-match={segment.candidate.matches_draft ? 'true' : 'false'}
                        className={segment.candidate.matches_draft
                            ? 'bg-success/25 text-success-content underline decoration-solid underline-offset-2'
                            : 'bg-warning/25 text-warning-content underline decoration-wavy underline-offset-2'}
                    >
                        {segment.text}
                        <span className="sr-only">
                            {segment.candidate.matches_draft
                                ? t`(entspricht dem Entwurf)`
                                : t`(Abweichung zum Entwurf)`}
                        </span>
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
