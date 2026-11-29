/**
 * Kennzahl einer Katalogzeile (D-107).
 *
 * Die Referenztabelle speichert beschreibende Bezeichnungen wie
 * „9190 - Provisionen und Lizenzen", aber `e1a_code` akzeptiert nur bis zu
 * acht Zeichen. Führende KZ-Ziffern bleiben erhalten, das E1B-Präfix bleibt
 * fachlich relevant (E1Statement::codeFor gruppiert danach).
 *
 * EUE-034: `9100 - Waren` → `9100`, aber `E1B 9460 - Mieteinnahmen` →
 * `E1B 9460`. Führende Ziffern allein würden Mieteinnahmen fälschlich als
 * 9040/E1A buchen.
 */
export const kzFromE1a = (e1a: string | null | undefined): string | null => {
    const value = e1a?.trim() ?? '';
    const e1b = /^E1B\s*(\d+)/i.exec(value);
    if (e1b) return `E1B ${e1b[1]}`;
    const e1aPrefix = /^E1A\s*(\d+)/i.exec(value);
    if (e1aPrefix) return e1aPrefix[1];
    const match = /^\d+/.exec(value);
    return match ? match[0] : null;
};
