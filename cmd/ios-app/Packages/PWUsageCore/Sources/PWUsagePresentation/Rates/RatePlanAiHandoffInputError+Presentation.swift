import PWUsageCore

extension RatePlanAiHandoffInputError {
    var message: String {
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
