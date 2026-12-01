import 'package:flutter/material.dart';

/// Lets any scrollable slide the keyboard away, dismisses it when the user
/// taps outside the field, and shows a hide button while the keyboard is up.
class KeyboardDismiss extends StatelessWidget {
  const KeyboardDismiss({super.key, required this.child});

  final Widget child;

  /// Screens that place their own hide control increment this so the floating
  /// button does not cover Send.
  static final ValueNotifier<int> floatingHidden = ValueNotifier(0);

  static void suppressFloating() => floatingHidden.value++;

  static void restoreFloating() {
    if (floatingHidden.value > 0) floatingHidden.value--;
  }

  @override
  Widget build(BuildContext context) {
    final inset = MediaQuery.viewInsetsOf(context).bottom;
    return ScrollConfiguration(
      behavior: const MaterialScrollBehavior().copyWith(
        keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      ),
      child: ValueListenableBuilder<int>(
        valueListenable: floatingHidden,
        builder: (context, hidden, _) {
          return Stack(
            children: [
              Listener(
                behavior: HitTestBehavior.translucent,
                onPointerDown: (event) {
                  final focus = FocusManager.instance.primaryFocus;
                  if (focus == null || !focus.hasFocus) return;
                  final box = focus.context?.findRenderObject();
                  if (box is RenderBox && box.hasSize) {
                    final rect = box.localToGlobal(Offset.zero) & box.size;
                    if (rect.contains(event.position)) return;
                  }
                  focus.unfocus();
                },
                child: child,
              ),
              if (inset > 0 && hidden == 0)
                Positioned(
                  right: 12,
                  bottom: inset + 8,
                  child: Material(
                    color: const Color(0xE6000000),
                    shape: const CircleBorder(),
                    elevation: 4,
                    child: IconButton(
                      tooltip: 'Hide keyboard',
                      icon: const Icon(Icons.keyboard_hide, color: Colors.white),
                      onPressed: () =>
                          FocusManager.instance.primaryFocus?.unfocus(),
                    ),
                  ),
                ),
            ],
          );
        },
      ),
    );
  }
}
