/** Case-insensitive string comparator */
export const compareText = (a: string, b: string): number => {
    const x = a.toLowerCase(), y = b.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
};

/** Case-insensitive id comparator, so rows don't jump while states change */
export const compareIds = (a: { id: string }, b: { id: string }): number => compareText(a.id, b.id);
