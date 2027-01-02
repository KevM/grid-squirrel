export class SmartShiftJobsNotFoundError extends Error {
    constructor(message = 'Job not found.') {
        super(message);
        this.name = 'SmartShiftJobsNotFoundError';
    }
}
