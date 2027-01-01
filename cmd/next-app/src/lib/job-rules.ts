import { embeddedRules } from './embedded-rules';
import artifact from './job-rules.generated.json';

export const jobRules = embeddedRules<{
    tagLimit(): number;
    tagLength(): number;
    tagCharacter(code: number): number;
    snap(value: number): number;
    target(current: number, desired: number): number;
    power(level: number): number;
    display(value: number, unit: number): number;
    canonical(value: number, unit: number): number;
}>(artifact);
