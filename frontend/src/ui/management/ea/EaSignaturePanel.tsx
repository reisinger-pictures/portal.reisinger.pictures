import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { formatLocaleDate } from '../../../logic/utils';
import {
    useEaDocuments,
    useEaSignatures,
} from '../../../logic/useEa';
import EaSignatureDialog from './EaSignatureDialog';

interface Props {
    year: number;
    month: number;
    /** Tab navigation offered by the 422 guidance inside the dialog. */
    onOpenReceipts?: () => void;
    onOpenMonth?: () => void;
}

const isTestProvider = (provider: string): boolean => provider.toLowerCase().includes('test');

/** Same German mapping as the month panel (`none`, `pending`, `signed`, `failed`). */
function signatureStatusLabel(status: string): string {
    switch (status) {
        case 'signed': return t`vorhanden`;
        case 'pending': return t`ausstehend`;
        case 'failed': return t`fehlgeschlagen`;
        case 'none': return t`keine`;
        default: return t`unbekannt`;
    }
}

/** `signed_at` is an ISO timestamp; the overview shows the German calendar date. */
function signedAtLabel(value: string | null): string {
    if (value === null) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : formatLocaleDate(date);
}

export default function EaSignaturePanel({year, month, onOpenReceipts, onOpenMonth}: Props) {
    const signatures = useEaSignatures(year);
    const documents = useEaDocuments(year);
    const [isDialogOpen, setIsDialogOpen] = useState(false);
    const [lastWasTest, setLastWasTest] = useState(false);

    const signed = (isTest: boolean) => {
        setLastWasTest(isTest);
        void signatures.mutate();
    };

    if (signatures.isLoading) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="status">
                <div className="card-body p-6">
                    <span className="loading loading-spinner loading-md" aria-hidden="true"/>
                    <p className="mt-2"><Trans>Signaturen werden geladen …</Trans></p>
                </div>
            </div>
        );
    }

    if (signatures.error || !signatures.data) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="alert">
                <div className="card-body p-6">
                    <h2 className="card-title text-primary"><Trans>Signaturen nicht verfügbar</Trans></h2>
                    <p>
                        <Trans>Die Signaturen konnten nicht geladen werden. Prüfen Sie Ihre Verbindung und laden Sie die Liste erneut.</Trans>
                    </p>
                    <div>
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => void signatures.mutate()}>
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    const items = signatures.data.signatures;
    const availableDocuments = documents.data?.documents ?? [];

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm">
            <div className="card-body p-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h2 className="card-title text-primary"><Trans>Signatur</Trans></h2>
                        <p className="text-sm opacity-70">
                            <Trans>Der Signaturstatus je Monat wird hier festgehalten. Testanbieter sind gekennzeichnet und ersetzen keine rechtsverbindliche Signatur.</Trans>
                        </p>
                    </div>
                    <button type="button" className="btn btn-primary btn-sm"
                            data-testid="ea-signature-open"
                            onClick={() => setIsDialogOpen(true)}>
                        <Trans>Signatur erfassen</Trans>
                    </button>
                </div>

                {lastWasTest && (
                    <div className="alert alert-warning mt-4" role="status">
                        <span><Trans>Testmodus: Die zuletzt erfasste Signatur dient nur zur Erprobung.</Trans></span>
                    </div>
                )}

                {items.length === 0 ? (
                    <p className="opacity-70 mt-4">
                        <Trans>Noch keine Signaturen erfasst. Erfassen Sie die vorhandene Signatur eines Monats über die Schaltfläche „Signatur erfassen“.</Trans>
                    </p>
                ) : (
                    <div className="overflow-x-auto mt-4">
                        <table className="table table-sm">
                            <thead>
                                <tr>
                                    <th><Trans>Monat</Trans></th>
                                    <th><Trans>Anbieter</Trans></th>
                                    <th><Trans>Status</Trans></th>
                                    <th><Trans>Signiert am</Trans></th>
                                    <th><Trans>Notiz</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {items.map((signature) => (
                                    <tr key={signature.id}>
                                        <td>{signature.month}</td>
                                        <td>
                                            {signature.provider}
                                            {isTestProvider(signature.provider) && (
                                                <span className="badge badge-warning badge-outline ml-2"><Trans>Test</Trans></span>
                                            )}
                                        </td>
                                        <td>{signatureStatusLabel(signature.status)}</td>
                                        <td>{signedAtLabel(signature.signed_at)}</td>
                                        <td>{signature.note ?? '—'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}

                {isDialogOpen && (
                    <EaSignatureDialog
                        year={year}
                        month={month}
                        documents={availableDocuments}
                        onClose={() => setIsDialogOpen(false)}
                        onSigned={signed}
                        onOpenReceipts={onOpenReceipts}
                        onOpenMonth={onOpenMonth}
                    />
                )}
            </div>
        </div>
    );
}
