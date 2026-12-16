import ExpoModulesCore
import UIKit

public final class RefractNativeImagePasteModule: Module {
  private var bindings: [Int: RefractImagePasteBinding] = [:]

  public func definition() -> ModuleDefinition {
    Name("RefractNativeImagePaste")
    Events("onPaste")

    AsyncFunction("bind") { (reactTag: Int) in
      if self.bindings[reactTag] != nil { return }
      guard let view = self.appContext?.findView(withTag: reactTag, ofType: UIView.self),
            let binding = RefractImagePasteBinding.bind(to: view, reactTag: reactTag, handler: { [weak self] event in
              self?.sendEvent("onPaste", event)
            }) else {
        throw NativeImagePasteViewException()
      }
      self.bindings[reactTag] = binding
    }.runOnQueue(.main)

    AsyncFunction("unbind") { (reactTag: Int) in
      self.bindings.removeValue(forKey: reactTag)?.invalidate()
    }.runOnQueue(.main)

    OnDestroy {
      // Expo can release a module from a background queue on reload.
      let bindings = Array(self.bindings.values)
      self.bindings.removeAll()
      DispatchQueue.main.async {
        bindings.forEach { $0.invalidate() }
      }
    }
  }
}

private final class NativeImagePasteViewException: Exception {
  override var reason: String { "The message input is not mounted for native image paste." }
}
