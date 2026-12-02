/**
 * German alphabetical ordering for EA select options (#235).
 * `sortGerman` returns a sorted copy and never mutates the source — reference
 * data must keep its API order for defaults, calculations and payloads.
 */
export function compareGerman(left: string, right: string): number {
    return left.localeCompare(right, 'de');
}

export function sortGerman<T>(items: readonly T[], label: (item: T) => string): T[] {
    return [...items].sort((left, right) => compareGerman(label(left), label(right)));
}
