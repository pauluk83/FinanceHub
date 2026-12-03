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
            // The copied web build (`npm run bundle:ios`). It is gitignored, so a
            // fresh checkout needs the command before the app can be built.
            resources: [
                .copy("Resources/web"),
            ],
            swiftSettings: [
                // The UIKit delegates below are only ever called on the main thread,
                // but Swift 6's default strict concurrency makes that unverifiable.
                .swiftLanguageMode(.v5),
            ]
        ),
    ]
)
