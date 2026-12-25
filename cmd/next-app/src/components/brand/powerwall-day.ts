export const scenarios = {
    sunny: 'Sunny day',
    winter: 'Cloudy winter day',
    grid: 'Without a battery',
};

export type Scenario = keyof typeof scenarios;

function ramp(hour: number, start: number, end: number) {
    return Math.max(0, Math.min(1, (hour - start) / (end - start)));
}

// Positive flow follows the wiring from the pole to the meter, then to the battery.
// The two legs are independent: discharging into the home is not a grid export.
export function energyDirections(scenario: Scenario, minute: number) {
    const hour = minute / 60;
    if (scenario === 'winter') {
        if (hour >= 7 && hour < 20) return { grid: 0, battery: -1 };
        return { grid: 1, battery: hour >= 3 && hour < 7 ? 1 : 0 };
    }
    if (hour >= 9 && hour < 16) {
        return scenario === 'grid' ? { grid: -1, battery: 0 } : { grid: 0, battery: 1 };
    }
    if (scenario === 'sunny' && hour >= 18 && hour < 23) return { grid: 0, battery: -1 };
    return { grid: hour >= 7 && hour < 9 ? 0 : 1, battery: 0 };
}

// Illustrative days. Each ends at the next day's starting charge.
export function powerwallDay(scenario: Scenario, minute: number) {
    const hour = minute / 60;
    const winter = scenario === 'winter';
    const peak = hour >= (winter ? 7 : 18) && hour < (winter ? 20 : 22);
    const daylight = winter
        ? ramp(hour, 6, 8) - ramp(hour, 15.5, 17)
        : ramp(hour, 5.5, 7.5) - ramp(hour, 15.5, 17.5);
    const awake = winter
        ? ramp(hour, 7, 7.5) - ramp(hour, 16.5, 17)
        : ramp(hour, 6.5, 7) - ramp(hour, 17, 17.5);
    const charge = winter
        ? 22 + 72 * ramp(hour, 3, 7) - 72 * ramp(hour, 7, 20)
        : 22 + 70 * ramp(hour, 9, 16) - 70 * ramp(hour, 18, 23);
    const sunset = winter ? 17.5 : 18;
    const porch = ramp(hour, sunset, sunset + 0.2) - ramp(hour, 23, 23.25);
    const lamp = ramp(hour, sunset + 0.7, sunset + 0.9) - ramp(hour, 22.5, 22.75);
    return { daylight, awake, peak, charge: scenario === 'grid' ? null : Math.round(charge), porch, lamp };
}

export function describeDay(scenario: Scenario, minute: number) {
    const hour = minute / 60;
    if (scenario === 'winter') {
        if (hour < 3) return 'The house is quiet. Off-peak charging starts at 3 AM.';
        if (hour < 7) return 'The Powerwall is filling up while grid power is cheapest.';
        if (hour < 17) return 'The panels supply some of what the house needs. The Powerwall covers the rest.';
        if (hour < 20) return 'The sun has set. Power bought at the Off-Peak rate keeps the lights on.';
        return 'The house made it through peak hours without buying grid power. The battery has 22% left.';
    }
    if (hour < 7 || hour >= 23) return 'The lights are off. The grid supplies the house at the lower rate until morning.';
    if (hour < 9) return 'The sun is up. Solar starts to cover the house.';
    if (scenario === 'grid') {
        if (hour < 16) return 'The house uses what it needs. Extra solar goes to the grid for a credit on your bill.';
        if (hour < 18) return 'As sunlight fades, the house starts buying power. None of the midday solar is stored.';
        if (hour < 22) return 'Your midday credit covers less than a fifth of the cost of the same amount of power now.';
        return 'Rates have dropped, but you’ve already paid the Peak rate for dinner.';
    }
    if (hour < 16) return 'Solar runs the house. The extra goes into the Powerwall.';
    if (hour < 18) return 'The Powerwall saves the afternoon’s solar for the 6 PM rate change.';
    if (hour < 18.7) return 'The Powerwall now supplies the porch light.';
    if (hour < 22) return 'Stored solar runs the lights and appliances, so you skip the Peak rate.';
    return 'Peak hours are over. The Powerwall finishes supplying the lights before bedtime.';
}
