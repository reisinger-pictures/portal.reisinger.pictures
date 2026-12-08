import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useEffect, useRef } from 'react';
import type { McpCatalog } from '../../api';
import {
    mcpCatalogGroups,
    mcpCatalogPermissionIds,
    mcpGroupPermissionIds,
    mcpGroupSelectionSummary,
    mcpSelectionSummary,
} from '../../logic/useMcpAccess';

interface BulkCheckboxProps {
    id: string;
    testId: string;
    label: string;
    ariaLabel: string;
    checked: boolean;
    indeterminate: boolean;
    onChange: () => void;
}

/** A checkbox with a native mixed state; `indeterminate` is DOM-only in React. */
function BulkCheckbox({id, testId, label, ariaLabel, checked, indeterminate, onChange}: BulkCheckboxProps) {
    const inputRef = useRef<HTMLInputElement | null>(null);
    useEffect(() => {
        if (inputRef.current) inputRef.current.indeterminate = indeterminate;
    }, [indeterminate]);

    return (
        <label
            className="label cursor-pointer justify-start gap-3 p-2 rounded hover:bg-base-100 transition-colors"
            htmlFor={id}
        >
            <input
                ref={inputRef}
                id={id}
                type="checkbox"
                checked={checked}
                onChange={onChange}
                aria-label={ariaLabel}
                data-testid={testId}
                className="checkbox checkbox-primary shrink-0"
            />
            <span className="label-text font-bold">{label}</span>
        </label>
    );
}

interface McpPermissionPickerProps {
    catalog: McpCatalog | null | undefined;
    selected: readonly string[];
    onToggle: (id: string) => void;
    /** Replaces the whole selection with the exact ids of an all/group toggle. */
    onSetScopes: (ids: readonly string[]) => void;
    /** Stable id prefix so create form and edit dialog never share DOM ids. */
    idPrefix: string;
    /** Defaults to the create form's handle; the edit dialog passes its own. */
    testIdPrefix?: string;
}

/**
 * One grouped permission UI for both creation and later edits (D-139). It
 * offers only what the backend listed for the current user's live roles, so a
 * user can add and remove rights inside that ceiling but never exceed it.
 * The all/group checkboxes are bulk shortcuts; the counters are display only.
 */
export default function McpPermissionPicker({
    catalog,
    selected,
    onToggle,
    onSetScopes,
    idPrefix,
    testIdPrefix = 'mcp-permission',
}: McpPermissionPickerProps) {
    // The API sends a flat permission list; groups are a display-only derivation.
    const groups = mcpCatalogGroups(catalog);
    const allIds = mcpCatalogPermissionIds(catalog);
    const summary = mcpSelectionSummary(catalog, selected);
    const selectedIds = new Set(selected);

    const allChecked = allIds.length > 0 && allIds.every(id => selectedIds.has(id));
    const allIndeterminate = !allChecked && allIds.some(id => selectedIds.has(id));

    const selectedPermissions = summary.permissions.selected;
    const totalPermissions = summary.permissions.total;
    const selectedTools = summary.tools.selected;
    const totalTools = summary.tools.total;
    const allLabel = t`Alle Berechtigungen`;
    const counterText = t`${selectedPermissions} von ${totalPermissions} Berechtigungen · ${selectedTools} von ${totalTools} Tools aktiv`;

    /** Group toggles keep every id outside that group untouched. */
    const setGroupScopes = (ids: readonly string[], select: boolean) => {
        const groupIds = new Set(ids);
        const remaining = selected.filter(id => !groupIds.has(id));
        onSetScopes(select ? [...remaining, ...ids] : remaining);
    };

    return (
        <fieldset className="border border-base-300 rounded-box p-4">
            <legend className="font-bold px-2"><Trans>Berechtigungen</Trans></legend>
            <p className="text-sm opacity-70 mb-3">
                <Trans>Wähle nur die Operationen, die der Assistent wirklich braucht. Weniger ist sicherer.</Trans>
            </p>
            {!catalog && <p role="status"><Trans>Berechtigungen werden geladen …</Trans></p>}
            {catalog && (
                <>
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                        <BulkCheckbox
                            id={`${idPrefix}-all`}
                            testId={`${testIdPrefix}-all`}
                            label={allLabel}
                            ariaLabel={allLabel}
                            checked={allChecked}
                            indeterminate={allIndeterminate}
                            onChange={() => onSetScopes(allChecked ? [] : allIds)}
                        />
                        <span className="badge badge-sm badge-ghost" data-testid={`${testIdPrefix}-summary`}>
                            {counterText}
                        </span>
                    </div>
                    {groups.map(group => {
                        const groupIds = mcpGroupPermissionIds(catalog, group.id);
                        const groupChecked = groupIds.every(id => selectedIds.has(id));
                        const groupIndeterminate = !groupChecked && groupIds.some(id => selectedIds.has(id));
                        const groupSummary = mcpGroupSelectionSummary(catalog, group.id, selected);
                        const groupToolsSelected = groupSummary.tools.selected;
                        const groupToolsTotal = groupSummary.tools.total;
                        const groupLabel = group.label;
                        const groupAllLabel = t`Alle Berechtigungen in ${groupLabel}`;
                        const groupCounterText = t`${groupToolsSelected}/${groupToolsTotal} Tools`;
                        return (
                            <div key={group.id} className="mb-4">
                                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                                    <h3 className="font-bold">{group.label}</h3>
                                    <span
                                        className="badge badge-sm badge-ghost"
                                        data-testid={`${testIdPrefix}-group-${group.id}-summary`}
                                    >
                                        {groupCounterText}
                                    </span>
                                </div>
                                <BulkCheckbox
                                    id={`${idPrefix}-group-${group.id}`}
                                    testId={`${testIdPrefix}-group-${group.id}`}
                                    label={groupAllLabel}
                                    ariaLabel={groupAllLabel}
                                    checked={groupChecked}
                                    indeterminate={groupIndeterminate}
                                    onChange={() => setGroupScopes(groupIds, !groupChecked)}
                                />
                                <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
                                    {(group.permissions ?? []).map(permission => {
                                        const inputId = `${idPrefix}-${permission.id}`;
                                        return (
                                            <label
                                                key={permission.id}
                                                className="label cursor-pointer justify-start gap-3 p-2 rounded hover:bg-base-100 transition-colors"
                                                htmlFor={inputId}
                                            >
                                                <input
                                                    id={inputId}
                                                    type="checkbox"
                                                    checked={selected.includes(permission.id)}
                                                    onChange={() => onToggle(permission.id)}
                                                    data-testid={`${testIdPrefix}-${permission.id}`}
                                                    className="checkbox checkbox-primary shrink-0"
                                                />
                                                <span className="label-text min-w-0">
                                                    <span className="font-bold">{permission.label}</span>
                                                    <span className="block text-sm opacity-70">{permission.description}</span>
                                                    <span className="block text-xs opacity-60 break-all">
                                                        {(permission.tool_names ?? []).join(', ')}
                                                    </span>
                                                    {permission.read_only && (
                                                        <span className="badge badge-sm badge-ghost mt-1"><Trans>Nur lesen</Trans></span>
                                                    )}
                                                </span>
                                            </label>
                                        );
                                    })}
                                </div>
                            </div>
                        );
                    })}
                    {groups.length === 0 && (
                        <p className="text-sm opacity-70"><Trans>Für deine Rolle sind keine Berechtigungen verfügbar.</Trans></p>
                    )}
                </>
            )}
        </fieldset>
    );
}
