import SwiftUI
import UIKit

/// Apple's Liquid Glass material on iOS 26 and newer, and a frosted material on
/// older systems. The glass is a UIKit visual effect because the shell itself is
/// a UIKit host; SwiftUI chrome wraps it through `GlassCard`.
struct LiquidGlassSurface: UIViewRepresentable {
    var cornerRadius: CGFloat = 28
    var tint: Color?
    var interactive = false

    func makeUIView(context: Context) -> UIVisualEffectView {
        let view = UIVisualEffectView()
        view.isUserInteractionEnabled = false
        view.clipsToBounds = true
        view.layer.cornerCurve = .continuous
        view.layer.cornerRadius = cornerRadius
        apply(to: view)
        return view
    }

    func updateUIView(_ view: UIVisualEffectView, context: Context) {
        apply(to: view)
    }

    private func apply(to view: UIVisualEffectView) {
        view.layer.cornerRadius = cornerRadius
        if #available(iOS 26.0, *) {
            let glass = UIGlassEffect(style: .regular)
            glass.isInteractive = interactive
            glass.tintColor = tint.map { UIColor($0) }
            view.effect = glass
        } else {
            view.effect = UIBlurEffect(style: .systemUltraThinMaterialDark)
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
                        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                            .strokeBorder(.white.opacity(0.22), lineWidth: 0.8)
                    }
                    .shadow(color: .black.opacity(0.45), radius: 30, y: 18)
            }
    }
}

/// The night sky the glass refracts: deep teal and blue washes over near-black.
struct GlassBackdrop: View {
    var body: some View {
        ZStack {
            LinearGradient(
                colors: [
                    Color(red: 0.016, green: 0.035, blue: 0.062),
                    Color(red: 0.024, green: 0.075, blue: 0.10),
                    Color(red: 0.014, green: 0.027, blue: 0.047),
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            Circle()
                .fill(Color.teal.opacity(0.28))
                .frame(width: 300, height: 300)
                .blur(radius: 80)
                .offset(x: -120, y: -240)
            Circle()
                .fill(Color.blue.opacity(0.24))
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
