import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:radio_app/core/models/discover_audio_models.dart';
import 'package:radio_app/features/discovery/discover_audio_tab.dart';

void main() {
  final options = [
    const DiscoverGenreOption(
      id: 'pop',
      label: 'Pop',
      songCount: 40,
      isFavorite: false,
    ),
    const DiscoverGenreOption(
      id: 'rap',
      label: 'Rap',
      songCount: 12,
      isFavorite: true,
    ),
  ];

  Future<List<String>?> openSheet(WidgetTester tester) async {
    List<String>? applied;
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () async {
              applied = await showModalBottomSheet<List<String>>(
                context: context,
                builder: (_) => DiscoverGenreFilterSheet(
                  options: options,
                  initial: const [],
                ),
              );
            },
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    return () async {
      await tester.pumpAndSettle();
      return applied;
    }();
  }

  testWidgets('genre filter lists favorites before popular genres', (
    tester,
  ) async {
    await openSheet(tester);
    expect(find.text('Your favorite genres'), findsOneWidget);
    expect(find.text('Most popular'), findsOneWidget);
    expect(find.text('Disliked'), findsNothing);
    expect(
      tester.getTopLeft(find.text('Rap')).dy,
      lessThan(tester.getTopLeft(find.text('Pop')).dy),
    );
  });

  testWidgets('select all and clear all update the applied genres', (
    tester,
  ) async {
    List<String>? applied;
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () async {
              applied = await showModalBottomSheet<List<String>>(
                context: context,
                builder: (_) => DiscoverGenreFilterSheet(
                  options: options,
                  initial: const ['rap'],
                ),
              );
            },
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Select all'));
    await tester.pump();
    await tester.tap(find.text('Apply'));
    await tester.pumpAndSettle();
    expect(applied, containsAll(['pop', 'rap']));

    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Clear all'));
    await tester.pump();
    await tester.tap(find.text('Apply'));
    await tester.pumpAndSettle();
    expect(applied, isEmpty);
  });

  testWidgets('empty deck offers a preference reset and a full reset', (
    tester,
  ) async {
    var kept = 0;
    var full = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: DiscoverDeckResetActions(
            onKeepPreferences: () => kept++,
            onFullReset: () => full++,
          ),
        ),
      ),
    );
    expect(find.text('Reset deck and save preferences'), findsOneWidget);
    expect(find.text('Reset deck entirely'), findsOneWidget);
    await tester.tap(find.text('Reset deck and save preferences'));
    await tester.tap(find.text('Reset deck entirely'));
    expect(kept, 1);
    expect(full, 1);
  });
}
