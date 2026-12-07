import { Trans } from '@lingui/react/macro';
import type { McpCatalog } from '../../api';
import { mcpCatalogGroups } from '../../logic/useMcpAccess';

interface McpPermissionPickerProps {
    catalog: McpCatalog | null | undefined;
    selected: readonly string[];
    onToggle: (id: string) => void;
    /** Stable id prefix so create form and edit dialog never share DOM ids. */
    idPrefix: string;
    /** Defaults to the create form's handle; the edit dialog passes its own. */
    testIdPrefix?: string;
}

/**
 * One grouped permission UI for both creation and later edits (D-139). It
 * offers only what the backend listed for the current user's live roles, so a
 * user can add and remove rights inside that ceiling but never exceed it.
 */
export default function McpPermissionPicker({
    catalog,
    selected,
    onToggle,
    idPrefix,
    testIdPrefix = 'mcp-permission',
}: McpPermissionPickerProps) {
    // The API sends a flat permission list; groups are a display-only derivation.
    const groups = mcpCatalogGroups(catalog);
    return (
        <fieldset className="border border-base-300 rounded-box p-4">
            <legend className="font-bold px-2"><Trans>Berechtigungen</Trans></legend>
            <p className="text-sm opacity-70 mb-3">
                <Trans>Wähle nur die Operationen, die der Assistent wirklich braucht. Weniger ist sicherer.</Trans>
            </p>
            {!catalog && <p role="status"><Trans>Berechtigungen werden geladen …</Trans></p>}
            {groups.map(group => (
                <div key={group.id} className="mb-4">
                    <h3 className="font-bold mb-1">{group.label}</h3>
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
            ))}
            {catalog && groups.length === 0 && (
                <p className="text-sm opacity-70"><Trans>Für deine Rolle sind keine Berechtigungen verfügbar.</Trans></p>
            )}
        </fieldset>
    );
}
