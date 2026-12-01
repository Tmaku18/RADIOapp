import 'package:flutter/gestures.dart';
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
              if (inset > 0 && hidden == 0) const _HideKeyboardButton(),
            ],
          );
        },
      ),
    );
  }
}

/// Sits just above the focused field, on its leading edge, so it does not
/// cover a Send button beside the field.
class _HideKeyboardButton extends StatefulWidget {
  const _HideKeyboardButton();

  @override
  State<_HideKeyboardButton> createState() => _HideKeyboardButtonState();
}

class _HideKeyboardButtonState extends State<_HideKeyboardButton> {
  static const double _extent = 48;
  double _left = 8;
  double _bottom = 8;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _schedule();
  }

  void _schedule() {
    WidgetsBinding.instance.addPostFrameCallback((_) => _place());
  }

  void _place() {
    if (!mounted) return;
    final media = MediaQuery.of(context);
    final inset = media.viewInsets.bottom;
    if (inset <= 0) return;
    var left = 8.0;
    var bottom = inset + 8;
    final focus = FocusManager.instance.primaryFocus;
    final object = focus?.context?.findRenderObject();
    if (object is RenderBox && object.attached && object.hasSize) {
      final origin = object.localToGlobal(Offset.zero);
      final top = origin.dy - _extent - 12;
      if (top >= media.padding.top) {
        final maxLeft = media.size.width - _extent - 8;
        left = origin.dx.clamp(8.0, maxLeft).toDouble();
        bottom = media.size.height - top - _extent;
      }
    }
    if ((_left - left).abs() > 1 || (_bottom - bottom).abs() > 1) {
      setState(() {
        _left = left;
        _bottom = bottom;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    if (MediaQuery.viewInsetsOf(context).bottom <= 0) {
      return const SizedBox.shrink();
    }
    _schedule();
    return Positioned(
      left: _left,
      bottom: _bottom,
      child: Semantics(
        button: true,
        label: 'Hide keyboard',
        child: GestureDetector(
          onTap: () => FocusManager.instance.primaryFocus?.unfocus(),
          child: const Material(
            color: Color(0xE6000000),
            shape: CircleBorder(),
            elevation: 4,
            child: SizedBox(
              width: _extent,
              height: _extent,
              child: Icon(Icons.keyboard_hide, color: Colors.white),
            ),
          ),
        ),
      ),
    );
  }
}

/// Keeps a modal sheet on screen while the keyboard is open.
///
/// A downward swipe still drops the keyboard. The sheet itself only follows
/// that swipe once the keyboard is already closed, so Comments and Live Chat
/// stay open while someone is typing.
class KeepSheetWhileTyping extends StatefulWidget {
  const KeepSheetWhileTyping({super.key, required this.child});

  final Widget child;

  @override
  State<KeepSheetWhileTyping> createState() => _KeepSheetWhileTypingState();
}

class _KeepSheetWhileTypingState extends State<KeepSheetWhileTyping> {
  bool _keyboardOpen = false;
  late final Map<Type, GestureRecognizerFactory> _gestures =
      <Type, GestureRecognizerFactory>{
        _SheetHoldRecognizer:
            GestureRecognizerFactoryWithHandlers<_SheetHoldRecognizer>(
              () => _SheetHoldRecognizer(),
              (instance) {
                instance
                  ..absorb = _keyboardOpen
                  ..onlyAcceptDragOnThreshold = true
                  ..onStart = (_) {
                    FocusManager.instance.primaryFocus?.unfocus();
                  }
                  ..onUpdate = (_) {}
                  ..onEnd = (_) {};
              },
            ),
      };

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _keyboardOpen = MediaQuery.viewInsetsOf(context).bottom > 0;
  }

  @override
  Widget build(BuildContext context) {
    _keyboardOpen = MediaQuery.viewInsetsOf(context).bottom > 0;
    return RawGestureDetector(
      behavior: HitTestBehavior.translucent,
      gestures: _gestures,
      child: widget.child,
    );
  }
}

/// Claims a downward drag that started while the keyboard was open so the
/// bottom sheet's own drag does not dismiss the route. Scrollable lists stay
/// in front of this recognizer and keep scrolling.
class _SheetHoldRecognizer extends VerticalDragGestureRecognizer {
  bool absorb = false;

  @override
  void addAllowedPointer(PointerDownEvent event) {
    super.addAllowedPointer(event);
    if (!absorb) {
      resolve(GestureDisposition.rejected);
    }
  }
}
