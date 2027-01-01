/** Fill by sample position, extending the first and last measured values to the edges.
 * History smooths left-to-right. TRMNL averages independent windows over the filled series.
 */
export function smoothSoc(readings: readonly (number | null | undefined)[], mode: 'left-to-right' | 'centered'): number[] {
    const filled: number[] = [];
    let previous = -1;
    for (let i = 0; i < readings.length; i++) {
        const value = readings[i];
        if (typeof value !== 'number') continue;
        if (previous < 0) {
            while (filled.length < i) filled.push(value);
        } else {
            const left = filled[previous];
            for (let j = previous + 1; j < i; j++) {
                filled.push(left + (value - left) * ((j - previous) / (i - previous)));
            }
        }
        filled.push(value);
        previous = i;
    }
    if (previous < 0) return [];
    while (filled.length < readings.length) filled.push(filled[previous]);

    const output = mode === 'centered' ? new Array<number>(filled.length) : filled;
    for (let i = 0; i < filled.length; i++) {
        const start = Math.max(0, i - 2);
        const end = Math.min(filled.length, i + 3);
        let sum = 0;
        for (let j = start; j < end; j++) sum += filled[j];
        output[i] = sum / (end - start);
    }
    return output;
}
