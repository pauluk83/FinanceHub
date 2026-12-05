import UIKit

/// A one-handed amount pad.
///
/// The page can ask for it (`financehubShell.call('keypad')`), so a phone entry
/// does not depend on the system decimal keyboard: the pad sits in a sheet you
/// can reach with a thumb, has a delete key and a Done button, and refuses a
/// second decimal point rather than letting a malformed amount through.
@MainActor
final class AmountKeypadViewController: UIViewController {
    private let currency: String
    private let completion: (String?) -> Void
    private var entry: String
    private var finished = false

    private let amountLabel = UILabel()
    private let hintLabel = UILabel()

    init(initial: String, currency: String = "£", completion: @escaping (String?) -> Void) {
        self.entry = AmountKeypadViewController.sanitise(initial)
        self.currency = currency
        self.completion = completion
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .pageSheet
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.04, green: 0.05, blue: 0.07, alpha: 1)
        if let sheet = sheetPresentationController {
            sheet.detents = [.medium()]
            sheet.prefersGrabberVisible = true
            sheet.preferredCornerRadius = 24
        }
        buildLayout()
        updateLabel()
    }

    /// A swipe down closes the sheet without a completed pad, which is a cancel.
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if !finished {
            finished = true
            completion(nil)
        }
    }

    // MARK: - Layout

    private func buildLayout() {
        let header = UIStackView(arrangedSubviews: [
            barButton("Cancel", action: #selector(cancel)),
            spacer(),
            barButton("Done", action: #selector(done), emphasised: true),
        ])
        header.axis = .horizontal
        header.alignment = .center

        hintLabel.text = "Amount"
        hintLabel.font = .preferredFont(forTextStyle: .subheadline)
        hintLabel.textColor = .secondaryLabel
        hintLabel.textAlignment = .center

        amountLabel.font = .monospacedDigitSystemFont(ofSize: 44, weight: .semibold)
        amountLabel.textColor = .label
        amountLabel.textAlignment = .center
        amountLabel.adjustsFontSizeToFitWidth = true
        amountLabel.minimumScaleFactor = 0.6
        amountLabel.accessibilityTraits = .updatesFrequently

        let keys = UIStackView()
        keys.axis = .vertical
        keys.spacing = 10
        for row in [["1", "2", "3"], ["4", "5", "6"], ["7", "8", "9"], [".", "0", "⌫"]] {
            let line = UIStackView(arrangedSubviews: row.map(key))
            line.axis = .horizontal
            line.distribution = .fillEqually
            line.spacing = 10
            keys.addArrangedSubview(line)
            line.heightAnchor.constraint(equalToConstant: 56).isActive = true
        }

        let stack = UIStackView(arrangedSubviews: [header, hintLabel, amountLabel, keys])
        stack.axis = .vertical
        stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8),
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 18),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -18),
            stack.bottomAnchor.constraint(lessThanOrEqualTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12),
        ])
    }

    private func barButton(_ title: String, action: Selector, emphasised: Bool = false) -> UIButton {
        let button = UIButton(type: .system)
        button.setTitle(title, for: .normal)
        button.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        button.setTitleColor(emphasised ? .systemBlue : .secondaryLabel, for: .normal)
        button.addTarget(self, action: action, for: .touchUpInside)
        button.contentEdgeInsets = UIEdgeInsets(top: 8, left: 4, bottom: 8, right: 4)
        return button
    }

    private func spacer() -> UIView {
        let view = UIView()
        view.setContentHuggingPriority(.defaultLow, for: .horizontal)
        return view
    }

    private func key(_ title: String) -> UIButton {
        let button = UIButton(type: .system)
        button.setTitle(title, for: .normal)
        button.titleLabel?.font = .systemFont(ofSize: 26, weight: .medium)
        button.setTitleColor(.label, for: .normal)
        button.backgroundColor = UIColor(white: 1, alpha: 0.08)
        button.layer.cornerRadius = 14
        button.addAction(UIAction { [weak self] _ in
            switch title {
            case "⌫": self?.backspace()
            default: self?.append(title)
            }
        }, for: .touchUpInside)
        button.accessibilityLabel = title == "⌫" ? "Delete" : title
        return button
    }

    // MARK: - Entry

    @objc private func cancel() { finish(nil) }

    @objc private func done() {
        finish(entry.isEmpty || entry == "." ? nil : entry)
    }

    private func append(_ character: String) {
        if character == "." {
            guard !entry.contains(".") else { return }
            entry = entry.isEmpty ? "0." : entry + "."
        } else {
            // Nine digits before the point and two after is every amount this
            // budget can carry; typing more is a slip, not intent.
            let parts = entry.split(separator: ".", omittingEmptySubsequences: false)
            if parts.count == 2, parts[1].count >= 2 { return }
            if parts.count == 1, parts[0].count >= 9 { return }
            entry += character
        }
        updateLabel()
    }

    private func backspace() {
        guard !entry.isEmpty else { return }
        entry.removeLast()
        updateLabel()
    }

    private func updateLabel() {
        amountLabel.text = currency + (entry.isEmpty ? "0" : entry)
        UIAccessibility.post(notification: .layoutChanged, argument: amountLabel)
    }

    private func finish(_ value: String?) {
        guard !finished else { return }
        finished = true
        dismiss(animated: true) { [completion] in completion(value) }
    }

    /// What the field already held, reduced to digits and one point.
    static func sanitise(_ value: String) -> String {
        var digits = ""
        var point = false
        for character in value {
            if character.isNumber {
                digits.append(character)
            } else if (character == "." || character == ","), !point, !digits.isEmpty {
                digits.append(".")
                point = true
            }
        }
        if digits.hasPrefix(".") { digits = "0" + digits }
        return digits
    }
}
