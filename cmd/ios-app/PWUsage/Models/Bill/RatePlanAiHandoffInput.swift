import Foundation

enum RatePlanAiHandoffInputError: LocalizedError, Equatable {
    case empty
    case missingJSONObject
    case invalidJSON
    case unsupportedSchema(String?)

    var errorDescription: String? {
        switch self {
        case .empty:
            return "Paste the AI assistant response or JSON block to preview changes."
        case .missingJSONObject:
            return "Could not find a JSON object in the pasted text. Include the ```json block from your AI assistant."
        case .invalidJSON:
            return "Could not parse JSON from the pasted text. Check that the JSON block is complete."
        case .unsupportedSchema(let found):
            let expected = RatePlanAiHandoffInput.expectedSchema
            if let found, !found.isEmpty {
                return "Unsupported schema \"\(found)\". Expected \"\(expected)\"."
            }
            return "Missing schema field. Expected \"\(expected)\"."
        }
    }
}

enum RatePlanAiHandoffInput {
    nonisolated static let expectedSchema = "grid-squirrel-rate-plan-handoff/v1"

    private struct SchemaEnvelope: Decodable {
        let schema: String?
    }

    static func extractValidatedJSON(from rawInput: String) -> Result<String, RatePlanAiHandoffInputError> {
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
