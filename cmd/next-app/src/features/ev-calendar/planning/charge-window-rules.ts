import { embeddedRules } from '@/lib/embedded-rules';
import artifact from '@/lib/charge-window-rules.generated.json';

const rules = embeddedRules<{
    memory: WebAssembly.Memory;
    __heap_base: WebAssembly.Global;
    price(ptr: number): void;
    preferred(cost: number, incumbent: number): number;
    project(ptr: number, count: number): number;
}>(artifact);

// This freestanding module has no allocator. Reuse the space after the stack for
// one synchronous call, copying results out before the next call can overwrite it.
const offset = Number(rules.__heap_base.value);
function scratch(count: number) {
    const missing = offset + count * Float64Array.BYTES_PER_ELEMENT - rules.memory.buffer.byteLength;
    if (missing > 0) rules.memory.grow(Math.ceil(missing / 65536));
    return new Float64Array(rules.memory.buffer, offset, count);
}

export function priceSlice(start: number, end: number, cycleEnd: number, power: number,
    bank: number, buy: number, sell: number) {
    const out = scratch(7);
    out.set([start, end, cycleEnd, power, bank, buy, sell]);
    rules.price(offset);
    const [current, later, cushion, cost] = out;
    return { current, later, cushion, cost };
}

export const preferred = (cost: number, incumbent: number) => Boolean(rules.preferred(cost, incumbent));

export function projectBattery(events: readonly { atSec: number; batteryKwh: number }[],
    battery: number, time: number, adding = NaN, ceiling = 0) {
    const data = scratch(4 + events.length * 2);
    data.set([battery, time, adding, ceiling]);
    events.forEach((event, i) => {
        data[4 + 2 * i] = event.atSec;
        data[4 + 2 * i + 1] = event.batteryKwh;
    });
    return rules.project(offset, events.length * 2);
}
