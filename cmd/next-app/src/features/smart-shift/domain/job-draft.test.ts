import { describe, expect, it } from 'vitest';
import { JOB_TEMPLATES, STARTER_LOAD_PROFILES } from '../../load-planning/domain/job-catalog';
import { displayEfficiency, jobDraft, jobFields } from './job-draft';

const template = JOB_TEMPLATES.find(item => item.draft.kind === 'car')!.draft;
const car = STARTER_LOAD_PROFILES.find(item => item.kind === 'car')!;

describe('job drafts', () => {
    it('keeps the exact driving efficiency through rounded display units', () => {
        const draft = jobDraft(template, []);
        const metric = displayEfficiency(3.3247, 'wh_per_mi', '');
        const miles = displayEfficiency(metric.canonicalEfficiency, 'mi_per_kwh', metric.efficiencyInput);
        expect(miles.efficiencyInput).toBe('3.3');
        expect(jobFields({ ...draft, ...miles }).carSettings?.efficiencyMiPerKwh).toBe(3.3247);
    });

    it('distinguishes a blank efficiency from invalid input', () => {
        const draft = jobDraft(template, []);
        expect(jobFields(draft).carSettings?.efficiencyMiPerKwh).toBeNull();
        expect(() => jobFields({ ...draft, efficiencyInput: '-1' })).toThrow('valid driving efficiency');
    });

    it('only defaults the first car and preserves an explicit opt-out', () => {
        expect(jobDraft(template, []).isDefaultCalendarCar).toBe(true);
        expect(jobDraft(template, [car]).isDefaultCalendarCar).toBe(false);
        const saved = { ...car, carSettings: { ...car.carSettings!, isDefaultCalendarCar: false } };
        expect(jobDraft(saved, [saved]).isDefaultCalendarCar).toBe(false);
    });

    it('sends only custom load fields for a non-car job', () => {
        const draft = jobDraft(JOB_TEMPLATES.find(item => item.draft.kind === 'custom')!.draft, []);
        expect(jobFields({ ...draft, name: '  Pump ', size: 'small', energyKwh: '1.5', durationHours: '2' }))
            .toEqual({ name: 'Pump', size: 'small', energyKwh: 1.5, durationHours: 2 });
    });
});
