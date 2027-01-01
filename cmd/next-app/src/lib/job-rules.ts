import { embeddedRules } from './embedded-rules';
import artifact from './job-rules.generated.json';

export const jobRules = embeddedRules<{
    snap(value: number): number;
    target(current: number, desired: number): number;
    power(level: number): number;
    display(value: number, unit: number): number;
    canonical(value: number, unit: number): number;
}>(artifact);
