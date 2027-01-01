export interface LatLng {
    latitude: number;
    longitude: number;
}

/** A provider identity is only for the transient map response. */
export interface LocatedPlace extends LatLng {
    applePlaceId?: string;
    applePlaceName?: string;
}

export interface TransientMapStop extends LocatedPlace {
    weatherLocation?: LatLng;
    eventUidHash: string;
    vehicleJobId: string;
    date: string;
    title: string;
}
