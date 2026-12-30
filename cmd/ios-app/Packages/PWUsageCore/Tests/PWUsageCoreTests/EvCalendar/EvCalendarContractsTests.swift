import Foundation
@testable import PWUsageCore
import Testing

@Suite("EV calendar API contracts")
struct EvCalendarContractsTests {
    @Test("A newer sync replaces matches without overwriting the calendar color")
    func calendarSyncMetadata() throws {
        let legacy = try JSONDecoder().decode(EvCalendarSubscription.self, from: Data("""
        {"id":"s","siteId":"home","label":"Work","urlHost":"example.org","taggedOnly":false,"maxRoundTripMiles":400}
        """.utf8))
        #expect(legacy.matchedTags == nil)
        #expect(legacy.color == nil)
        let newer = EvCalendarSubscription(
            id: "s", siteId: "home", label: "Work", urlHost: "example.org", taggedOnly: false,
            maxRoundTripMiles: 400, lastFetchedAt: "2026-12-30T12:00:00Z", color: "pink", matchedTags: ["m3"])
        let synced = legacy.withSyncResult(ifNewerIn: newer)
        #expect(synced.matchedTags == ["m3"])
        #expect(synced.color == nil)
        #expect(newer.withSyncResult(ifNewerIn: legacy) == newer)
    }

    @Test("Settings keeps shared labels without retaining individual departures")
    func sharedTrips() throws {
        let data = Data("""
        {"subscriptions":[],"ignoredLocations":[],"shared":{"members":["Rae"],"integrations":["Calendar"],
        "trips":[{"departure":"2030-01-01T10:00:00.000Z","vehicle":"Car","energy":3.5}]}}
        """.utf8)
        let response = try JSONDecoder().decode(EvCalendarSubscriptionsResponse.self, from: data)
        let shared = try #require(response.shared)
        #expect(shared.members == ["Rae"])
        #expect(shared.integrations == ["Calendar"])
        let encoded = try JSONEncoder().encode(shared)
        let json = try #require(String(data: encoded, encoding: .utf8))
        #expect(!json.contains("departure"))
        #expect(response.subscriptions.isEmpty)
    }

    @Test("The starter car keeps untagged events when another car joins")
    func starterCarIsDefault() {
        let cars = LoadProfileDefaults.defaultProfiles.filter { $0.kind == .car }
        #expect(cars.count == 1)
        #expect(cars.first?.carSettings?.isDefaultCalendarCar == true)
    }

    @Test("Decodes forecast envelope with charge sessions, daily totals, and detected charge")
    func decodesForecastEnvelope() throws {
        let decoded = try JSONDecoder().decode(EvCalendarForecastEnvelope.self, from: Data(sampleForecastJSON.utf8))
        #expect(decoded.forecast.calendarAdvice == nil)
        let updated = sampleForecastJSON.replacingOccurrences(
            of: #""syncStatus": "ok""#, with: #""syncStatus": "ok", "calendarAdvice": "Choose a default car""#)
        let current = try JSONDecoder().decode(EvCalendarForecastEnvelope.self, from: Data(updated.utf8))
        #expect(current.forecast.calendarAdvice == "Choose a default car")
        #expect(decoded.forecast.siteId == "site-1")
        #expect(decoded.forecast.subscriptions.first?.urlHost == "calendar.google.com")
        #expect(decoded.forecast.detectedCharge?.addedWallKwh == 18.4)
        #expect(decoded.forecast.vehicles.first?.charge1?.periodName == "Super Off-Peak")
        #expect(decoded.forecast.billSummary.totalExportCushionKwh == 8.0)
    }

    @Test("A home top-up with a required stop survives decoding and saving exactly once")
    func stopCharge() throws {
        let json = sampleForecastJSON
            .replacingOccurrences(of: "charge_planned", with: "exceeds_capacity")
            .replacingOccurrences(of: #""charge1": {"#,
                                  with: #""charge1": null, "stopCharge": {"needsChargingStop": true,"#)
        let envelope = try JSONDecoder().decode(EvCalendarForecastEnvelope.self, from: Data(json.utf8))
        let plan = try #require(envelope.forecast.vehicles.first)
        #expect(plan.charge1?.needsChargingStop == true)
        #expect(plan.sessions.count == 1)
        let saved = try JSONEncoder().encode(plan)
        #expect(try JSONDecoder().decode(EvVehicleChargePlan.self, from: saved) == plan)
    }

    @Test("Stop windows follow either an ordinary first charge or a stop top-up in order")
    func dependentWindows() throws {
        let data = Data(sampleForecastJSON.utf8)
        let sample = try JSONDecoder().decode(EvCalendarForecastEnvelope.self, from: data)
        let first = try #require(sample.forecast.vehicles.first?.charge1)
        let encoded = try JSONEncoder().encode(first)
        let next = try #require(String(data: encoded, encoding: .utf8))
            .replacingOccurrences(of: "2026-12-08", with: "2026-12-09")
        for firstKey in ["charge1", "stopCharge"] {
            let json = sampleForecastJSON
                .replacingOccurrences(of: "charge1", with: firstKey)
                .replacingOccurrences(of: #""charge2": null"#,
                                      with: #""charge2": null, "additionalCharges": [\#(next)]"#)
            let decoded = try JSONDecoder().decode(EvCalendarForecastEnvelope.self, from: Data(json.utf8))
            let plan = try #require(decoded.forecast.vehicles.first)
            #expect(plan.sessions.count == 2)
            #expect(plan.charge1?.startAt.hasPrefix("2026-12-08") == true)
            #expect(plan.charge2?.startAt.hasPrefix("2026-12-09") == true)
        }
    }

    private var sampleForecastJSON: String {
        """
        {
          "forecast": {
            "siteId": "site-1",
            "timeZone": "America/Chicago",
            "currencyCode": "USD",
            "hasCalendars": true,
            "subscriptions": [
              {
                "id": "sub-1",
                "siteId": "site-1",
                "label": "Personal",
                "urlHost": "calendar.google.com",
                "taggedOnly": false,
                "maxRoundTripMiles": 400,
                "lastFetchedAt": "2026-12-07T10:00:00Z",
                "lastParsedAt": "2026-12-07T10:00:00Z",
                "lastStatus": "ok"
              }
            ],
            "lastSyncedAt": "2026-12-07T10:00:00Z",
            "syncStatus": "ok",
            "detectedCharge": {
              "vehicleJobId": "car-1",
              "vehicleName": "Model Y",
              "addedWallKwh": 18.4,
              "estimatedSocPct": 68,
              "chargeEndedAt": "2026-12-07T08:30:00Z",
              "candidates": [
                { "vehicleJobId": "car-1", "vehicleName": "Model Y", "estimatedSocPct": 68 }
              ]
            },
            "vehicles": [
              {
                "vehicleJobId": "car-1",
                "vehicleName": "Model Y",
                "capacityKwh": 75,
                "targetStateOfCharge": 80,
                "comfortFloorPct": 20,
                "estimatedSoc": {
                  "socPct": 45,
                  "source": "manual",
                  "confidence": "anchored",
                  "recordedAt": "2026-12-07T07:00:00Z"
                },
                "status": "charge_planned",
                "mode": "two_charges",
                "avoidedChargeNote": null,
                "total10DayWallKwh": 32.5,
                "coveredDays": 10,
                "dailyTotals": [
                  { "date": "2026-12-08", "totalWallKwh": 14.2, "tripCount": 2 }
                ],
                "charge1": {
                  "startAt": "2026-12-08T01:00:00-06:00",
                  "endAt": "2026-12-08T05:00:00-06:00",
                  "deadlineAt": "2026-12-08T08:00:00-06:00",
                  "wallKwh": 26.2,
                  "fromSocPct": 45,
                  "toSocPct": 80,
                  "periodName": "Super Off-Peak",
                  "estimatedCost": 2.36,
                  "baselineCost": 6.55,
                  "estimatedSavings": 4.19,
                  "usesExportCushion": true,
                  "exportCushionKwh": 8.0,
                  "gridKwh": 18.2,
                  "coveredThroughDate": "2026-12-10"
                },
                "charge2": null
              }
            ],
            "billSummary": {
              "hasPlannedCharges": true,
              "totalPlannedWallKwh": 26.2,
              "totalEstimatedCost": 2.36,
              "totalExportCushionKwh": 8.0,
              "totalGridKwh": 18.2,
              "currencyCode": "USD"
            },
            "generatedAt": "2026-12-07T10:05:00Z"
          }
        }
        """
    }

    @Test("Decodes trips response and transient map stops")
    func decodesTripsAndMapStops() throws {
        let tripsJSON = """
        {
          "trips": [
            {
              "id": 12,
              "subscriptionId": "sub-1",
              "vehicleJobId": "car-1",
              "eventUidHash": "abc123",
              "date": "2026-12-08",
              "startAt": "2026-12-08T09:00:00-06:00",
              "endAt": "2026-12-08T10:00:00-06:00",
              "displayTitle": "Client visit",
              "distanceMiles": 34.6,
              "estimatedWallKwh": 11.4,
              "chainedFromPrevious": false,
              "excluded": false,
              "skipReason": null
            }
          ],
          "ignoredLocations": [
            { "id": 4, "label": "Downtown Gym", "createdAt": "2026-12-06T12:00:00Z" }
          ],
          "home": { "latitude": 30.2672, "longitude": -97.7431 }
        }
        """

        let stopsJSON = """
        {
          "home": { "latitude": 30.2672, "longitude": -97.7431 },
          "stops": [
            {
              "eventUidHash": "abc123",
              "vehicleJobId": "car-1",
              "date": "2026-12-08",
              "title": "Client visit",
              "latitude": 30.4021,
              "longitude": -97.7253
            }
          ]
        }
        """

        let trips = try JSONDecoder().decode(EvCalendarTripsResponse.self, from: Data(tripsJSON.utf8))
        let stops = try JSONDecoder().decode(EvTransientMapStopsResponse.self, from: Data(stopsJSON.utf8))
        #expect(trips.trips.count == 1)
        #expect(trips.trips.first?.distanceMiles == 34.6)
        #expect(trips.ignoredLocations.first?.label == "Downtown Gym")
        #expect(stops.stops.first?.id == "abc123:car-1")
    }
}
