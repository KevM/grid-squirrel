import Foundation

public enum RatePlanAiHandoffInputError: Error, Equatable, Sendable {
    case empty
    case missingJSONObject
    case invalidJSON
    case unsupportedSchema(String?)
}

public enum RatePlanAiHandoffInput {
    public static let expectedSchema = "grid-squirrel-rate-plan-handoff/v1"

    private struct SchemaEnvelope: Decodable {
        let schema: String?
    }

    public static func extractValidatedJSON(from rawInput: String) -> Result<String, RatePlanAiHandoffInputError> {
        let trimmed = rawInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return .failure(.empty) }
        guard let firstBrace = trimmed.firstIndex(of: "{"),
              let lastBrace = trimmed.lastIndex(of: "}"),
              firstBrace <= lastBrace
        else {
            return .failure(.missingJSONObject)
        }
        let candidate = String(trimmed[firstBrace ... lastBrace])
        guard let data = candidate.data(using: .utf8),
              let envelope = try? JSONDecoder().decode(SchemaEnvelope.self, from: data)
        else {
            return .failure(.invalidJSON)
        }
        guard envelope.schema == expectedSchema || envelope.schema == "pwusage-rate-plan-handoff/v1" else {
            return .failure(.unsupportedSchema(envelope.schema))
        }
        return .success(candidate)
    }
}
