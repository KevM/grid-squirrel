import CoreGraphics

/// The live card measures its tiles at the proposed width. Placement preserves
/// column order when stacked and gives both tiles in a row the same height.
struct PowerFlowGrid {
    struct Tile {
        let column: Int
        let row: Int
        let height: CGFloat
    }

    private let spacing: CGFloat = 10
    private let useStack: Bool
    let cardWidth: CGFloat

    init(width: CGFloat, stacked: Bool) {
        useStack = stacked || width < 280
        cardWidth = useStack ? width : (width - spacing) / 2
    }

    func frames(_ tiles: [Tile]) -> [CGRect] {
        var result = Array(repeating: CGRect.zero, count: tiles.count)
        var yPosition: CGFloat = 0
        if useStack {
            for column in 0 ... 1 {
                let indices = tiles.indices.filter { tiles[$0].column == column }
                    .sorted { tiles[$0].row < tiles[$1].row }
                for index in indices {
                    result[index] = CGRect(x: 0, y: yPosition, width: cardWidth, height: tiles[index].height)
                    yPosition += tiles[index].height + spacing
                }
            }
        } else {
            let maxRow = tiles.map(\.row).max() ?? 0
            for row in 0 ... maxRow {
                let indices = tiles.indices.filter { tiles[$0].row == row }
                let height = indices.map { tiles[$0].height }.max() ?? 0
                for index in indices {
                    result[index] = CGRect(x: CGFloat(tiles[index].column) * (cardWidth + spacing),
                                           y: yPosition, width: cardWidth, height: height)
                }
                yPosition += height + spacing
            }
        }
        return result
    }
}
