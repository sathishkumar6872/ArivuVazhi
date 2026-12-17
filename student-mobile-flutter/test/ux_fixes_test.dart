import 'package:flutter/services.dart' show rootBundle;
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:student/core/api.dart';
import 'package:student/core/app_state.dart';
import 'package:student/core/nav.dart';
import 'package:student/screens/account_screens.dart';
import 'package:student/screens/auth_screens.dart';
import 'package:student/screens/home_screens.dart';
import 'package:student/screens/tutor_screens.dart';
import 'package:student/widgets/ui.dart';

/// Pumps [child] inside the app scope (palette, language) at a phone-sized screen.
Future<void> pumpOnPhone(WidgetTester tester, Widget child, {Size size = const Size(360, 780)}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(AppScope(
    state: AppState(),
    child: MaterialApp(home: Scaffold(body: Padding(padding: const EdgeInsets.all(16), child: child))),
  ));
  await tester.pump();
}

void main() {
  group('Quick practice difficulty selector', () {
    for (final size in const [Size(320, 640), Size(360, 780), Size(412, 915)]) {
      testWidgets('readable labels and 48dp tap targets at ${size.width.toInt()}dp wide', (tester) async {
        String chosen = 'easy';
        await pumpOnPhone(
          tester,
          StatefulBuilder(
            builder: (context, setState) => Segment(
              options: levels,
              labels: levelName,
              value: chosen,
              onChange: (v) => setState(() => chosen = v),
            ),
          ),
          size: size,
        );
        expect(tester.takeException(), isNull, reason: 'no overflow');
        for (final label in const ['Easy', 'Medium', 'Hard']) {
          final text = find.text(label);
          expect(text, findsOneWidget, reason: 'display label, not the raw key');
          final style = tester.widget<AnimatedDefaultTextStyle>(find.ancestor(of: text, matching: find.byType(AnimatedDefaultTextStyle)).first).style;
          expect(style.fontSize, greaterThanOrEqualTo(segmentFontSize));
          expect(tester.getSize(find.ancestor(of: text, matching: find.byType(ConstrainedBox)).first).height, greaterThanOrEqualTo(segmentMinHeight));
        }
        expect(find.text('easy'), findsNothing);
        await tester.tap(find.text('Medium'));
        await tester.pump(const Duration(milliseconds: 300));
        expect(chosen, 'medium');
      });
    }

    testWidgets('all three options share one size; only weight and colour mark the selection', (tester) async {
      await pumpOnPhone(tester, Segment(options: levels, labels: levelName, value: 'hard', onChange: (_) {}));
      await tester.pump(const Duration(milliseconds: 300));
      final sizes = {
        for (final label in const ['Easy', 'Medium', 'Hard'])
          tester.widget<AnimatedDefaultTextStyle>(find.ancestor(of: find.text(label), matching: find.byType(AnimatedDefaultTextStyle)).first).style.fontSize,
      };
      expect(sizes.length, 1);
    });
  });

  group('Loading states', () {
    testWidgets('a labelled skeleton loader shows one loader (no extra spinner)', (tester) async {
      await pumpOnPhone(tester, const Loading(label: 'Loading practice…'));
      expect(find.text('Loading practice…'), findsOneWidget);
      expect(find.byType(CircularProgressIndicator), findsNothing);
      expect(find.byType(SkeletonCards), findsOneWidget);
    });

    for (final variant in [LoadingVariant.list, LoadingVariant.quiz]) {
      testWidgets('$variant shows only a skeleton', (tester) async {
        await pumpOnPhone(tester, Loading(variant: variant));
        expect(find.byType(Text), findsNothing);
        expect(find.byType(CircularProgressIndicator), findsNothing);
        expect(find.byType(SkeletonCards), findsOneWidget);
      });
    }

    testWidgets('the spinner variant is a single spinner', (tester) async {
      await pumpOnPhone(tester, const Loading(variant: LoadingVariant.spinner, label: 'Saving'));
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
    });

  });

  group('Navigation', () {
    test('a double tap on the same screen is recognised as the same route', () {
      final quick = AppRoute('quiz', {'examId': 'e1', 'title': 'Quick practice · Easy', 'difficulty': 'easy'});
      expect(sameRoute(quick, AppRoute('quiz', {'examId': 'e1', 'title': 'Quick practice · Easy', 'difficulty': 'easy'})), isTrue);
      expect(sameRoute(quick, AppRoute('quiz', {'examId': 'e1', 'title': 'Quick practice · Medium', 'difficulty': 'medium'})), isFalse);
      expect(sameRoute(quick, AppRoute('quiz', {'examId': 'e1', 'difficulty': 'easy'})), isFalse);
      expect(sameRoute(AppRoute('settings'), AppRoute('aiMemory')), isFalse);
      expect(sameRoute(AppRoute('settings'), AppRoute('settings')), isTrue);
    });

    test('Settings and AI learning memory are separate screens in the Profile tab', () {
      expect(tabOf(AppRoute('settings')), TabName.profile);
      expect(tabOf(AppRoute('aiMemory')), TabName.profile);
      expect(sameRoute(AppRoute('settings'), AppRoute('aiMemory')), isFalse);
    });
  });

  group('AI Tutor', () {
    test('every ready-made doubt has a label and a full question to send', () {
      expect(tutorSuggestions, isNotEmpty);
      for (final (label, _, _, question) in tutorSuggestions) {
        expect(label.trim(), isNotEmpty);
        expect(question.trim().length, greaterThan(15));
      }
      // Tamil / Tanglish learners see that they can ask in their own way.
      expect(tutorSuggestions.any((row) => row.$4.contains('Tanglish')), isTrue);
    });
  });

  group('Session renewal', () {
    test('only a server refusal ends the session; network or server errors keep it', () {
      expect(refreshOutcomeFor(200), RefreshOutcome.renewed);
      expect(refreshOutcomeFor(401), RefreshOutcome.refused);
      expect(refreshOutcomeFor(null), RefreshOutcome.failed, reason: 'no connection');
      expect(refreshOutcomeFor(500), RefreshOutcome.failed);
      expect(refreshOutcomeFor(503), RefreshOutcome.failed);
      expect(refreshOutcomeFor(426), RefreshOutcome.failed, reason: 'update required is handled by its own screen');
    });

    testWidgets('after the session ends, sign-in opens on Login with a calm note', (tester) async {
      tester.view.physicalSize = const Size(412, 915);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(AppScope(
        state: AppState(),
        child: MaterialApp(home: Scaffold(body: AuthFlow(onDone: (_) {}, notice: 'Your session ended. Please sign in again to continue.'))),
      ));
      await tester.pump();
      expect(find.text('Login to ArivuVazhi'), findsOneWidget);
      expect(find.text('Your session ended. Please sign in again to continue.'), findsOneWidget);
    });
  });

  group('Brand', () {
    testWidgets('the wordmark shows the ArivuVazhi emblem, and the image is bundled', (tester) async {
      await pumpOnPhone(tester, const Column(children: [Wordmark(centered: true), Wordmark()]));
      expect(find.byType(BrandEmblem), findsNWidgets(2));
      expect(find.bySemanticsLabel('ArivuVazhi logo'), findsNWidgets(2));
      final bytes = await tester.runAsync(() => rootBundle.load(BrandEmblem.asset));
      expect(bytes!.lengthInBytes, greaterThan(1000));
    });
  });

  group('Profile', () {
    test('completion counts name, exam goal, mobile and education, and names the first missing one', () {
      final empty = Student.fromJson({'firstName': 'Anitha'});
      expect(profileCompletion(empty), (25, 'Pick the exam you are preparing for'));
      final full = Student.fromJson({
        'firstName': 'Anitha',
        'primaryExamId': 'tnpsc-g4',
        'phone': '9876543210',
        'education': [
          {'level': 'B.A.'},
        ],
      });
      expect(profileCompletion(full), (100, ''));
    });

    testWidgets('fits at 360dp: clear language chips, wide quick tiles, no duplicate Edit profile row', (tester) async {
      final user = Student.fromJson({
        'id': 'u1',
        'email': 'anitha@example.com',
        'firstName': 'Anitha',
        'lastName': 'R',
        'language': 'ta',
        'preferences': {'appLanguage': 'en'},
      });
      tester.view.physicalSize = const Size(360, 780);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(AppScope(
        state: AppState(),
        child: MaterialApp(home: Scaffold(body: ProfileScreen(user: user, go: (_) {}, logout: () async {}, onUser: (_) {}))),
      ));
      await tester.pump();
      expect(tester.takeException(), isNull, reason: 'no overflow at 360dp');
      expect(find.text('App: English'), findsOneWidget);
      expect(find.text('Questions: தமிழ்'), findsOneWidget);
      expect(find.text('Pick your exam'), findsOneWidget);
      expect(find.text('Achievements'), findsOneWidget);
      expect(find.text('Edit profile'), findsNothing);
    });

    for (final hasPhoto in [false, true]) {
      testWidgets('tapping the avatar offers camera and gallery${hasPhoto ? ', and remove when there is a photo' : ''}', (tester) async {
        final user = Student.fromJson({
          'id': 'u1',
          'email': 'anitha@example.com',
          'firstName': 'Anitha',
          if (hasPhoto) 'photoVersion': 'v1',
        });
        tester.view.physicalSize = const Size(360, 780);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        await tester.pumpWidget(AppScope(
          state: AppState(),
          child: MaterialApp(home: Scaffold(body: ProfileScreen(user: user, go: (_) {}, logout: () async {}, onUser: (_) {}))),
        ));
        await tester.pump();
        // Until a photo loads, the first letter shows.
        expect(find.text('A'), findsOneWidget);
        await tester.tap(find.byIcon(Icons.photo_camera));
        await tester.pumpAndSettle();
        expect(find.text('Profile photo'), findsOneWidget);
        expect(find.text('Take a photo'), findsOneWidget);
        expect(find.text('Choose from gallery'), findsOneWidget);
        expect(find.text('Remove photo'), hasPhoto ? findsOneWidget : findsNothing);
        expect(tester.takeException(), isNull);
      });
    }
  });

  group('Account', () {
    test('new password: same rule as sign-up, differs from the current one, typed twice the same', () {
      expect(newPasswordProblem('Old12345', 'Fresh2026', 'Fresh2026'), isNull);
      expect(newPasswordProblem('Old12345', 'short1', 'short1'), contains('8 characters'));
      expect(newPasswordProblem('Old12345', 'onlyletters', 'onlyletters'), contains('number'));
      expect(newPasswordProblem('Old12345', '1234567890', '1234567890'), contains('letter'));
      expect(newPasswordProblem('Same1234', 'Same1234', 'Same1234'), contains('different'));
      expect(newPasswordProblem('Old12345', 'Fresh2026', 'Fresh2027'), contains('match'));
    });

    testWidgets('Settings lists Change password and Delete account; delete warns before asking for the password', (tester) async {
      final user = Student.fromJson({'id': 'u1', 'email': 'a@example.com', 'firstName': 'Anitha', 'preferences': {}});
      tester.view.physicalSize = const Size(360, 780);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(AppScope(
        state: AppState(),
        child: MaterialApp(
          home: Scaffold(
            body: SettingsScreen(user: user, onUser: (_) {}, back: () {}, go: (_) {}, onSignedOut: () async {}),
          ),
        ),
      ));
      await tester.pump();
      expect(tester.takeException(), isNull, reason: 'no overflow at 360dp');
      expect(find.text('Change password'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('Delete account'), 200, scrollable: find.byType(Scrollable).first);
      await tester.tap(find.text('Delete account'));
      await tester.pumpAndSettle();
      expect(find.textContaining('cannot be undone'), findsOneWidget);
      expect(find.text('Delete my account'), findsOneWidget);
      // Empty password: the sheet explains instead of calling the server.
      await tester.tap(find.text('Delete my account'));
      await tester.pump();
      expect(find.text('Enter your password to confirm.'), findsOneWidget);
    });

    testWidgets('Settings links to the privacy policy', (tester) async {
      final user = Student.fromJson({'id': 'u1', 'email': 'a@example.com', 'firstName': 'Anitha', 'preferences': {}});
      tester.view.physicalSize = const Size(360, 780);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(AppScope(
        state: AppState(),
        child: MaterialApp(
          home: Scaffold(body: SettingsScreen(user: user, onUser: (_) {}, back: () {}, go: (_) {}, onSignedOut: () async {})),
        ),
      ));
      await tester.pump();
      await tester.scrollUntilVisible(find.text('Privacy policy'), 200, scrollable: find.byType(Scrollable).first);
      expect(find.text('Privacy policy'), findsOneWidget);
      expect(find.textContaining('reset is not connected'), findsNothing);
      expect(siteBase.endsWith('/api/v1'), isFalse);
    });

    testWidgets('Forgot password asks for the email, then a code and a new password', (tester) async {
      tester.view.physicalSize = const Size(360, 780);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(AppScope(
        state: AppState(),
        child: MaterialApp(home: Scaffold(body: AuthFlow(onDone: (_) {}, notice: 'Please sign in again.'))),
      ));
      await tester.pump();
      await tester.tap(find.text('Forgot password?'));
      await tester.pumpAndSettle();
      expect(find.text('Reset password'), findsOneWidget);
      expect(find.text('Send code'), findsOneWidget);
      expect(find.textContaining('not connected'), findsNothing);
      // No email yet: it explains instead of calling the server.
      await tester.tap(find.text('Send code'));
      await tester.pump();
      expect(find.text('Enter the email you registered with.'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  });

  group('Edit profile', () {
    test('mobile number: empty is fine, a 10-digit number is fine, anything else says why', () {
      expect(phoneProblem(''), isNull);
      expect(phoneProblem('9876543210'), isNull);
      expect(phoneProblem('+91 98765 43210'), isNull);
      expect(phoneProblem('98765-43210'), isNull);
      expect(phoneProblem('98765'), isNotNull);
      expect(phoneProblem('call me'), isNotNull);
    });

    test('year: four digits between 1950 and next year', () {
      expect(yearProblem('2022'), isNull);
      expect(yearProblem(''), isNotNull);
      expect(yearProblem('', required: false), isNull);
      expect(yearProblem('22'), isNotNull);
      expect(yearProblem('abcd'), isNotNull);
      expect(yearProblem('1900'), isNotNull);
      expect(yearProblem('${DateTime.now().year + 2}'), isNotNull);
    });

    testWidgets('shows each detail as its own row; tapping one opens a small form with its own Save', (tester) async {
      final user = Student.fromJson({
        'id': 'u1',
        'email': 'anitha@example.com',
        'role': 'student',
        'firstName': 'Anitha',
        'lastName': 'R',
        'phone': '',
        'language': 'ta',
        'education': [
          {'level': 'B.A.', 'institution': 'University of Madras', 'year': '2022'},
        ],
        'examHistory': [],
        'preferences': {'carryForward': true, 'notifications': true, 'appLanguage': 'en'},
      });
      tester.view.physicalSize = const Size(360, 780);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(AppScope(
        state: AppState(),
        child: MaterialApp(home: Scaffold(body: EditProfileScreen(user: user, onUser: (_) {}, back: () {}))),
      ));
      await tester.pump();
      expect(tester.takeException(), isNull, reason: 'no overflow at 360dp');
      expect(find.text('Anitha R'), findsWidgets);
      expect(find.text('Add mobile number'), findsOneWidget);
      // No long form and no page-level Save button any more.
      expect(find.text('Save changes'), findsNothing);

      await tester.tap(find.text('Add mobile number'));
      await tester.pumpAndSettle();
      expect(find.text('Mobile number'), findsWidgets);
      expect(find.text('Save'), findsOneWidget);
      Navigator.of(tester.element(find.text('Save'))).pop();
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(find.text('University of Madras · 2022'), 300, scrollable: find.byType(Scrollable).first);
      expect(find.text('University of Madras · 2022'), findsOneWidget);
      expect(find.text('Add a previous attempt'), findsOneWidget);
    });
  });

  group('Notification centre', () {
    test('dates show as day and month, and bad dates show nothing', () {
      expect(notificationDate(DateTime(2026, 12, 2, 10).toIso8601String()), '2 Dec');
      expect(notificationDate(''), '');
      expect(notificationDate('not a date'), '');
    });
  });
}
