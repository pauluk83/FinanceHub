import SwiftUI
import UIKit

/// Apple's Liquid Glass material on iOS 26 and newer, and a frosted material on
/// older systems. The glass is a UIKit visual effect because the shell itself is
/// a UIKit host; SwiftUI chrome wraps it through `GlassCard`.
struct LiquidGlassSurface: UIViewRepresentable {
    var cornerRadius: CGFloat = 28
    var tint: Color?

    func makeUIView(context: Context) -> UIVisualEffectView {
        let view = UIVisualEffectView()
        view.isUserInteractionEnabled = false
        apply(to: view)
        return view
    }

    func updateUIView(_ view: UIVisualEffectView, context: Context) {
        // Setting a fresh UIGlassEffect again on every SwiftUI update makes the
        // glass re-materialise during unrelated state changes. The shape and
        // tint only change when the view is rebuilt, so makeUIView owns them.
        guard view.effect == nil else { return }
        apply(to: view)
    }

    private func apply(to view: UIVisualEffectView) {
        if #available(iOS 26.0, *) {
            // Liquid Glass shapes itself through cornerConfiguration. Clipping
            // the layer instead would cut off its native specular edge, which
            // is what made the material look like a flat frosted card.
            view.cornerConfiguration = .corners(radius: .fixed(Double(cornerRadius)))
            let glass = UIGlassEffect(style: .regular)
            glass.tintColor = tint.map { UIColor($0) }
            view.effect = glass
        } else {
            view.layer.cornerRadius = cornerRadius
            view.layer.cornerCurve = .continuous
            view.clipsToBounds = true
            // Adaptive, so the light theme's lock and loading screens are not
            // forced into a dark material on iOS 17.
            view.effect = UIBlurEffect(style: .systemUltraThinMaterial)
        }
    }
}

/// A glass pane that keeps its content readable: the material sits behind the
/// content, with the thin specular rim the system controls use.
struct GlassCard<Content: View>: View {
    var cornerRadius: CGFloat = 30
    var tint: Color? = Color.teal.opacity(0.18)
    @ViewBuilder var content: Content

    var body: some View {
        content
            .padding(24)
            .background {
                LiquidGlassSurface(cornerRadius: cornerRadius, tint: tint)
                    .overlay {
                        // iOS 26's glass draws its own bright rim. The manual
                        // stroke is only for the older blurred fallback.
                        if #available(iOS 26.0, *) {
                            EmptyView()
                        } else {
                            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                                .strokeBorder(.primary.opacity(0.14), lineWidth: 0.8)
                        }
                    }
                    .shadow(color: .black.opacity(0.45), radius: 30, y: 18)
            }
    }
}

/// The sky the glass refracts: a night wash for the glass theme and a daylight
/// wash for Light, following the interface style the page selected.
struct GlassBackdrop: View {
    @Environment(\.colorScheme) private var scheme

    private var light: Bool { scheme == .light }

    var body: some View {
        ZStack {
            LinearGradient(
                colors: light
                    ? [
                        Color(red: 0.95, green: 0.98, blue: 1.0),
                        Color(red: 0.85, green: 0.94, blue: 0.96),
                        Color(red: 0.93, green: 0.96, blue: 1.0),
                    ]
                    : [
                        Color(red: 0.016, green: 0.035, blue: 0.062),
                        Color(red: 0.024, green: 0.075, blue: 0.10),
                        Color(red: 0.014, green: 0.027, blue: 0.047),
                    ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            Circle()
                .fill(Color.teal.opacity(light ? 0.16 : 0.28))
                .frame(width: 300, height: 300)
                .blur(radius: 80)
                .offset(x: -120, y: -240)
            Circle()
                .fill(Color.blue.opacity(light ? 0.14 : 0.24))
                .frame(width: 300, height: 300)
                .blur(radius: 90)
                .offset(x: 130, y: 260)
        }
        .ignoresSafeArea()
    }
}

extension View {
    /// The system's Liquid Glass button on iOS 26+, the old prominent style before it.
    @ViewBuilder func financeProminentButton() -> some View {
        if #available(iOS 26.0, *) {
            buttonStyle(.glassProminent)
        } else {
            buttonStyle(.borderedProminent)
        }
    }
}
