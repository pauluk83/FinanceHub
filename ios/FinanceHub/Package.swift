// swift-tools-version: 6.0

import PackageDescription

let package = Package(
    name: "FinanceHub",
    platforms: [
        .iOS(.v17),
    ],
    products: [
        // xtool bundles this library into FinanceHub.app; there is no executable target.
        .library(
            name: "FinanceHub",
            targets: ["FinanceHub"]
        ),
    ],
    targets: [
        .target(
            name: "FinanceHub",
            swiftSettings: [
                // The UIKit delegates below are only ever called on the main thread,
                // but Swift 6's default strict concurrency makes that unverifiable.
                .swiftLanguageMode(.v5),
            ]
        ),
    ]
)
