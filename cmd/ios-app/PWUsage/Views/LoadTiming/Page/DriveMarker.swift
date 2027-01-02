import MapKit

/// Measure along the road instead of picking the middle vertex. The return marker lands on the
/// opposite part of the road even when Maps uses the same streets in reverse.
struct DriveMarker {
    let coordinate: CLLocationCoordinate2D
    let degrees: Double

    init?(line: MKPolyline, fraction: Double = 0.36) {
        guard line.pointCount > 1 else { return nil }
        let points = line.points()
        let length = (1 ..< line.pointCount).reduce(0.0) { $0 + points[$1 - 1].distance(to: points[$1]) }
        var remaining = length * fraction
        for index in 1 ..< line.pointCount {
            let from = points[index - 1]
            let to = points[index]
            let distance = from.distance(to: to)
            guard distance > 0 else { continue }
            if remaining <= distance {
                let deltaX = to.x - from.x
                let deltaY = to.y - from.y
                coordinate = MKMapPoint(x: from.x + deltaX * remaining / distance,
                                        y: from.y + deltaY * remaining / distance).coordinate
                degrees = atan2(deltaY, deltaX) * 180 / .pi
                return
            }
            remaining -= distance
        }
        return nil
    }
}
