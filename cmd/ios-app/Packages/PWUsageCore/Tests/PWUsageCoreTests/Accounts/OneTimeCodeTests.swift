@testable import PWUsageCore
import Testing

@Suite("One-time code input")
struct OneTimeCodeTests {
    @Test("Six digits are kept as they are", arguments: ["123456", " 123 456 ", "123-456"])
    func testSixDigitsNormalize(input: String) {
        #expect(OneTimeCode.normalized(input) == "123456")
    }

    @Test(
        "Anything but exactly six ASCII digits is rejected",
        arguments: ["12345", "1234567", "12a456", "\u{0661}\u{0662}\u{0663}\u{0664}\u{0665}\u{0666}", "", "---"]
    )
    func testOtherInputIsNil(input: String) {
        #expect(OneTimeCode.normalized(input) == nil)
    }
}
