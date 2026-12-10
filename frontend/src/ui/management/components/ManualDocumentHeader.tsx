import { useId } from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {DocumentFormData} from '../../../api';
import {localTodayIsoDate} from '../../../logic/eaInputGuards';

interface Props {
    docType: 'invoice' | 'offer';
    data: DocumentFormData;
    dueDateOption: string;
    onUpdate: (field: string, value: string) => void;
    onOptionChange: (opt: string) => void;
    onServiceDateChange: (val: string) => void;
    /** RE-10: Nummer wurde beim Generieren reserviert — fest, nicht editierbar. */
    invoiceNumberReserved?: boolean;
    /** RE-10: Server-Vorschau fehlgeschlagen — keine erfundene Server-Nummer behaupten. */
    invoiceNumberPreviewFailed?: boolean;
}

export default function ManualDocumentHeader({ docType, data, dueDateOption, onUpdate, onOptionChange, onServiceDateChange, invoiceNumberReserved, invoiceNumberPreviewFailed }: Props) {
    const isOffer = docType === 'offer';
    // #404: kein Rechnungs-/Angebotsdatum in der Zukunft (Zahlungsziel bleibt frei).
    const todayIso = localTodayIsoDate();
    // RE-12: Label↔Feld-Assoziation per htmlFor/id (vorher fokussierte ein
    // Label-Klick nichts und Screenreader nannten das Feld nicht).
    const uid = useId();
    const invoiceNumberId = `${uid}-invoice-number`;
    const dateId = `${uid}-date`;
    const serviceDateId = `${uid}-service-date`;
    const dueLabelId = `${uid}-due-label`;
    const dueSelectId = `${uid}-due-date-option`;
    const dueTextId = `${uid}-due-date-text`;

    return (
        <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
            <h2 className="font-bold text-xl border-b border-base-300 pb-2 mb-4">
                {isOffer ? <Trans>Angebotsdetails</Trans> : <Trans>Rechnungsdetails</Trans>}
            </h2>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="form-control">
                    <label className="label" htmlFor={invoiceNumberId}><span className="label-text font-bold"><Trans>Belegnummer</Trans></span></label>
                    <input id={invoiceNumberId} required type="text" value={data.invoice_number}
                           readOnly={!isOffer && invoiceNumberReserved}
                           onChange={e => onUpdate('invoice_number', e.target.value)}
                           className="input input-bordered font-mono"/>
                    {!isOffer && invoiceNumberReserved && (
                        <span className="text-xs text-base-content/60">
                            <Trans>Diese Nummer wurde beim Generieren reserviert und ist fest.</Trans>
                        </span>
                    )}
                    {!isOffer && !invoiceNumberReserved && invoiceNumberPreviewFailed && (
                        <span className="text-xs text-base-content/60">
                            <Trans>Der Vorschlag des Servers konnte nicht geladen werden. Bitte eine eigene Nummer eingeben — sie wird beim Generieren geprüft und reserviert.</Trans>
                        </span>
                    )}
                    {!isOffer && !invoiceNumberReserved && !invoiceNumberPreviewFailed && (
                        <span className="text-xs text-base-content/60">
                            <Trans>Die Nummer ist ein Vorschlag des Servers und wird erst beim Generieren reserviert.</Trans>
                        </span>
                    )}
                </div>
                <div className="form-control">
                    <label className="label" htmlFor={dateId}><span
                        className="label-text font-bold">{isOffer ? 'Angebotsdatum' : 'Rechnungsdatum'}</span></label>
                    <input id={dateId} required type="date" max={todayIso} value={data.date} onChange={e => onUpdate('date', e.target.value)}
                           className="input input-bordered"/>
                </div>

                {!isOffer && (
                    <div className="form-control lg:col-span-2">
                        <label className="label" htmlFor={serviceDateId}><span className="label-text font-bold"><Trans>Leistungsdatum / Zeitraum</Trans></span></label>
                        <input
                            id={serviceDateId}
                            type="text"
                            value={data.service_date || ''}
                            onChange={e => onServiceDateChange(e.target.value)}
                            className="input input-bordered"
                            placeholder={t`Wird automatisch befüllt...`}
                        />
                    </div>
                )}

                <div className="form-control lg:col-span-2">
                    <label className="label" id={dueLabelId} htmlFor={dueSelectId}><span
                        className="label-text font-bold">                        {isOffer ? <Trans>Hinweistext (Gültigkeit & Annahme)</Trans> : <Trans>Zahlungsziel / Fälligkeitstext</Trans>}</span></label>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 w-full">
                        <select id={dueSelectId} className="select select-bordered w-full sm:col-span-1" value={dueDateOption}
                                onChange={e => onOptionChange(e.target.value)}>
                            <option value="0"><Trans>Standard</Trans></option>
                            <option value="custom"><Trans>Freitext...</Trans></option>
                        </select>
                        {dueDateOption !== 'custom' ? (
                            <div
                                className="input input-bordered bg-base-200 opacity-70 flex items-center overflow-hidden whitespace-nowrap sm:col-span-2"
                                title={data.due_date}>{data.due_date}</div>
                        ) : (
                            <input id={dueTextId} aria-labelledby={dueLabelId} type="text" required value={data.due_date}
                                   onChange={e => onUpdate('due_date', e.target.value)}
                                   className="input input-bordered w-full sm:col-span-2"                                     placeholder={t`Individueller Text...`}/>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
