export const scenarios = {
    sunny: 'Sunny day',
    winter: 'Cloudy winter day',
    grid: 'Without a battery',
};

export type Scenario = keyof typeof scenarios;

function ramp(hour: number, start: number, end: number) {
    return Math.max(0, Math.min(1, (hour - start) / (end - start)));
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
        if (hour < 7) return 'Little sun is forecast. The Powerwall charges from the grid at the lower rate before sunrise.';
        if (hour < 17) return 'Solar covers part of the load. The Powerwall supplies the rest while rates are high.';
        if (hour < 20) return 'Power stored before dawn runs the house through the evening peak.';
        return 'The house made it through peak hours without buying grid power. The battery has 22% left.';
    }
    if (hour < 7 || hour >= 23) return 'The lights are off. The grid supplies the house at the lower rate until morning.';
    if (hour < 9) return 'The sun is up. Solar starts to cover the house.';
    if (scenario === 'grid') {
        if (hour < 16) return 'Solar runs the house. The utility pays a small credit for the extra power sent to the grid.';
        if (hour < 18) return 'As sunlight fades, the house starts drawing power from the grid.';
        if (hour < 22) return 'Without a battery, you buy power back from the grid at the Peak rate.';
        return 'Peak hours are over. The house buys power at the lower rate.';
    }
    if (hour < 16) return 'Solar runs the house and charges the Powerwall with the extra power.';
    if (hour < 18) return 'The Powerwall holds the afternoon’s extra solar for peak hours.';
    if (hour < 18.7) return 'The Powerwall now supplies the porch light.';
    if (hour < 22) return 'Stored solar runs the lights and appliances. The grid stays idle.';
    return 'Peak hours are over. The Powerwall finishes supplying the lights before bedtime.';
}
