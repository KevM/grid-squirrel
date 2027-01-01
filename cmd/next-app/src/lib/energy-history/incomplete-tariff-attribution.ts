export class IncompleteTariffAttributionError extends Error {
    constructor() {
        super('Incomplete tariff attribution');
        this.name = 'IncompleteTariffAttributionError';
    }
}
