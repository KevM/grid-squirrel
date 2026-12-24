// Fail before importing any application, database or storage module.
console.error('Raw archive copy disabled. An isolated sanitized generation is required.');
process.exitCode = 1;
