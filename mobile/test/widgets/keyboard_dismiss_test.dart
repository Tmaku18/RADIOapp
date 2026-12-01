import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:radio_app/widgets/keyboard_dismiss.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('hide keyboard sits above the field and clear of send', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        builder: (context, child) =>
            KeyboardDismiss(child: child ?? const SizedBox.shrink()),
        home: Scaffold(
          resizeToAvoidBottomInset: true,
          body: Align(
            alignment: Alignment.bottomCenter,
            child: Row(
              children: [
                Expanded(child: TextField()),
                IconButton(onPressed: _noop, icon: Icon(Icons.send)),
              ],
            ),
          ),
        ),
      ),
    );

    await tester.showKeyboard(find.byType(TextField));
    tester.view.viewInsets = const FakeViewPadding(bottom: 280);
    addTearDown(tester.view.reset);
    await tester.pump();
    await tester.pump();

    final hide = tester.getRect(find.byIcon(Icons.keyboard_hide));
    final send = tester.getRect(find.byIcon(Icons.send));
    final field = tester.getRect(find.byType(TextField));
    expect(hide.overlaps(send), isFalse);
    expect(hide.overlaps(field), isFalse);
    expect(hide.bottom, lessThanOrEqualTo(field.top));
  });

  testWidgets('swipe down with the keyboard open keeps the sheet', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) {
            return Scaffold(
              body: Center(
                child: ElevatedButton(
                  onPressed: () {
                    showModalBottomSheet<void>(
                      context: context,
                      isScrollControlled: true,
                      showDragHandle: false,
                      builder: (ctx) => KeepSheetWhileTyping(
                        child: SizedBox(
                          height: 420,
                          child: Column(
                            children: [
                              const SizedBox(height: 28, child: Text('handle')),
                              const Expanded(
                                child: Center(child: Text('messages')),
                              ),
                              Row(
                                children: [
                                  const Expanded(child: TextField()),
                                  IconButton(
                                    onPressed: _noop,
                                    icon: const Icon(Icons.send),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      ),
                    );
                  },
                  child: const Text('open'),
                ),
              ),
            );
          },
        ),
      ),
    );

    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await tester.showKeyboard(find.byType(TextField));
    tester.view.viewInsets = const FakeViewPadding(bottom: 280);
    addTearDown(tester.view.reset);
    await tester.pump();

    await tester.drag(find.text('handle'), const Offset(0, 360));
    await tester.pumpAndSettle();

    expect(find.text('messages'), findsOneWidget);
    expect(find.text('open'), findsOneWidget);
  });

  testWidgets('swipe down closes the sheet once the keyboard is gone', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) {
            return Scaffold(
              body: Center(
                child: ElevatedButton(
                  onPressed: () {
                    showModalBottomSheet<void>(
                      context: context,
                      isScrollControlled: true,
                      showDragHandle: false,
                      builder: (ctx) => const KeepSheetWhileTyping(
                        child: SizedBox(
                          height: 420,
                          child: Align(
                            alignment: Alignment.topCenter,
                            child: SizedBox(height: 28, child: Text('handle')),
                          ),
                        ),
                      ),
                    );
                  },
                  child: const Text('open'),
                ),
              ),
            );
          },
        ),
      ),
    );

    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await tester.drag(find.text('handle'), const Offset(0, 360));
    await tester.pumpAndSettle();

    expect(find.text('handle'), findsNothing);
    expect(find.text('open'), findsOneWidget);
  });

  testWidgets('the message list still scrolls while the keyboard is open', (
    tester,
  ) async {
    final controller = ScrollController();
    addTearDown(controller.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) {
            return Scaffold(
              body: Center(
                child: ElevatedButton(
                  onPressed: () {
                    showModalBottomSheet<void>(
                      context: context,
                      isScrollControlled: true,
                      builder: (ctx) => KeepSheetWhileTyping(
                        child: SizedBox(
                          height: 420,
                          child: Column(
                            children: [
                              Expanded(
                                child: ListView.builder(
                                  controller: controller,
                                  itemCount: 40,
                                  itemBuilder: (_, i) => SizedBox(
                                    height: 48,
                                    child: Text('Item $i'),
                                  ),
                                ),
                              ),
                              const TextField(),
                            ],
                          ),
                        ),
                      ),
                    );
                  },
                  child: const Text('open'),
                ),
              ),
            );
          },
        ),
      ),
    );

    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await tester.showKeyboard(find.byType(TextField));
    tester.view.viewInsets = const FakeViewPadding(bottom: 200);
    addTearDown(tester.view.reset);
    await tester.pump();

    expect(controller.offset, 0);
    await tester.drag(find.text('Item 2'), const Offset(0, -180));
    await tester.pumpAndSettle();
    expect(controller.offset, greaterThan(40));
  });
}

void _noop() {}
