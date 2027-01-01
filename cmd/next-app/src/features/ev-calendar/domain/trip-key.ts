export const tripKey = (trip: { eventUidHash: string; vehicleJobId: string }) => `${trip.eventUidHash}:${trip.vehicleJobId}`;
