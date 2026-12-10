import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useState } from 'react';
import { addMcpIpRange, type McpIpRangeResult } from '../../logic/useMcpAccess';

interface McpIpAllowlistEditorProps {
    ranges: readonly string[];
    onChange: (ranges: string[]) => void;
    idPrefix: string;
    testIdPrefix?: string;
}

const errorText = (error: McpIpRangeResult['error']): string => {
    switch (error) {
        case 'empty':
            return t`Bitte eine Adresse oder einen CIDR-Block eingeben.`;
        case 'invalid':
            return t`Keine gültige IPv4-/IPv6-Adresse oder kein gültiger CIDR-Block.`;
        case 'duplicate':
            return t`Dieser Bereich ist bereits eingetragen.`;
        default:
            return '';
    }
};

/**
 * Optional allowlist, empty by default. The server validates authoritatively
 * (422 on an invalid range); this editor only prevents obvious bad input and
 * makes every stored range visible and removable.
 */
export default function McpIpAllowlistEditor({
    ranges,
    onChange,
    idPrefix,
    testIdPrefix = 'mcp-ip',
}: McpIpAllowlistEditorProps) {
    const [draft, setDraft] = useState('');
    const [error, setError] = useState<McpIpRangeResult['error']>(null);
    const inputId = `${idPrefix}-range`;
    const errorId = `${idPrefix}-error`;

    const handleAdd = () => {
        const result = addMcpIpRange(ranges, draft);
        if (result.error !== null) {
            setError(result.error);
            return;
        }
        onChange(result.ranges);
        setDraft('');
        setError(null);
    };

    return (
        <fieldset className="border border-base-300 rounded-box p-4">
            <legend className="font-bold px-2"><Trans>IP-Beschränkung (optional)</Trans></legend>
            <p role="alert" className="alert alert-warning py-2 text-sm mb-3">
                <Trans>
                    Cloud-Clients wie ChatGPT oder Claude nutzen dynamische ausgehende IPs. Eine aktive Liste
                    blockiert diese Clients. Leer gelassen ist der Zugang uneingeschränkt.
                </Trans>
            </p>
            <div className="form-control max-w-md">
                <label className="label" htmlFor={inputId}>
                    <span className="label-text font-bold"><Trans>IP-Adresse oder CIDR-Block</Trans></span>
                </label>
                <div className="join w-full">
                    <input
                        id={inputId}
                        type="text"
                        data-testid={`${testIdPrefix}-input`}
                        value={draft}
                        placeholder={t`z.B. 203.0.113.7 oder 2001:db8::/32`}
                        aria-invalid={error !== null}
                        aria-describedby={error !== null ? errorId : undefined}
                        onChange={event => {
                            setDraft(event.target.value);
                            setError(null);
                        }}
                        onKeyDown={event => {
                            if (event.key === 'Enter') {
                                event.preventDefault();
                                handleAdd();
                            }
                        }}
                        className={`input input-bordered join-item w-full font-mono text-sm ${error !== null ? 'input-error' : ''}`}
                    />
                    <button type="button" className="btn join-item" onClick={handleAdd}>
                        <Trans>Hinzufügen</Trans>
                    </button>
                </div>
                {error !== null && <span id={errorId} role="alert" className="text-error text-sm mt-1">{errorText(error)}</span>}
            </div>
            {ranges.length > 0 && (
                <div className="flex flex-wrap gap-2 mt-3" data-testid={`${testIdPrefix}-chips`}>
                    {ranges.map(range => {
                        const removeLabel = range;
                        return (
                            <span key={range} className="badge badge-outline gap-1" data-testid={`${testIdPrefix}-chip`}>
                                <code className="font-mono">{range}</code>
                                <button
                                    type="button"
                                    className="btn btn-ghost min-h-11 min-w-11 btn-square"
                                    aria-label={t`${removeLabel} entfernen`}
                                    onClick={() => onChange(ranges.filter(candidate => candidate !== range))}
                                >
                                    <span aria-hidden="true">✕</span>
                                </button>
                            </span>
                        );
                    })}
                </div>
            )}
            {ranges.length === 0 && (
                <p className="text-sm opacity-70 mt-3"><Trans>Keine IP-Beschränkung – alle Clients können die URL nutzen.</Trans></p>
            )}
        </fieldset>
    );
}
