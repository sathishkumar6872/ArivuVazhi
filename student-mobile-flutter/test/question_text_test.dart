import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:student/core/app_state.dart';
import 'package:student/widgets/question_text.dart';
import 'package:student/widgets/ui.dart';

List<String>? values(List<MatchRow>? rows) => rows?.map((row) => row.value).toList();

const matchStem = 'பின்வரும் சொல்–பொருள் இணைகளில் சரியாகப் பொருந்திய வரிசையைத் தேர்ந்தெடுக்கவும்: 1. அரண் 2. அவலம் 3. திண்மை 4. பாங்கு';

void main() {
  test('a numbered list in the stem is split into its items', () {
    final parts = splitStem(matchStem);
    expect(parts.lead, 'பின்வரும் சொல்–பொருள் இணைகளில் சரியாகப் பொருந்திய வரிசையைத் தேர்ந்தெடுக்கவும்:');
    expect(parts.items, ['அரண்', 'அவலம்', 'திண்மை', 'பாங்கு']);

    final phrases = splitStem('சொற்றொடர்களின் பொருளைச் சரியாகப் பொருத்தியுள்ள இணையைத் தேர்ந்தெடுக்கவும்: 1. கல்லில் பொறித்தது போல் 2. கைமேல் பலன் 3. முதுகு காட்டுதல் 4. செவிசாய்த்தல்');
    expect(phrases.items, ['கல்லில் பொறித்தது போல்', 'கைமேல் பலன்', 'முதுகு காட்டுதல்', 'செவிசாய்த்தல்']);

    expect(splitStem('Which are true?\n1) Alpha,\n2) Beta;\n(3) Gamma').items, ['Alpha', 'Beta', 'Gamma']);
  });

  test('the closing question after the list is kept apart, not glued to the last item', () {
    final tamil = splitStem('கீழ்க்கண்ட கூற்றுகளைக் கவனி: 1. முதல் கூற்று. 2. இரண்டாம் கூற்று. 3. மூன்றாம் கூற்று. சரியான கூற்றுகள் எவை?');
    expect(tamil.items, ['முதல் கூற்று.', 'இரண்டாம் கூற்று.', 'மூன்றாம் கூற்று.']);
    expect(tamil.ask, 'சரியான கூற்றுகள் எவை?');

    final english = splitStem('Consider: 1. The sun is a star. 2. The moon is a planet. Which of the above is correct?');
    expect(english.items.last, 'The moon is a planet.');
    expect(english.ask, 'Which of the above is correct?');

    final pairs = splitStem('பொருத்துக: 1. பொய்கையாழ்வார் — முதல் திருவந்தாதி 2. திருமழிசையாழ்வார் — நான்முகன் திருவந்தாதி சரியான இணைகளைத் தேர்ந்தெடுக்கவும்.');
    expect(pairs.items.last, 'திருமழிசையாழ்வார் — நான்முகன் திருவந்தாதி');
    expect(pairs.ask, 'சரியான இணைகளைத் தேர்ந்தெடுக்கவும்.');

    // A statement that only contains such a word is not mistaken for the question.
    expect(splitStem('Consider: 1. A. 2. சூரத் பிளவுக்குப் பின்னர் திலகர் தலைவராகத் தேர்ந்தெடுக்கப்பட்டார்.').ask, '');

    // A last item that is only a statement keeps its text.
    expect(splitStem('Read: 1. Alpha is first. 2. Beta is second.').ask, '');
    expect(splitStem(matchStem).ask, '');
  });

  test('Tamil labels (க. உ. ங. ச.) make a list too, and keep their own labels', () {
    const stem = 'பின்வரும் சொல்–பொருள் இணைகளைக் கவனிக்கவும்: க. அரண் — கோட்டை உ. ஆக்கம் — வளம் ங. இகல் — பகை ச. ஒழுக்கு — நடத்தை. இவற்றுள் பொருத்தமான இணைகள் அனைத்தும் இடம்பெற்றுள்ள வரிசை எது?';
    final parts = splitStem(stem);
    expect(parts.lead, 'பின்வரும் சொல்–பொருள் இணைகளைக் கவனிக்கவும்:');
    expect(parts.itemLabels, ['க', 'உ', 'ங', 'ச']);
    expect(parts.items, ['அரண் — கோட்டை', 'ஆக்கம் — வளம்', 'இகல் — பகை', 'ஒழுக்கு — நடத்தை.']);
    expect(parts.ask, 'இவற்றுள் பொருத்தமான இணைகள் அனைத்தும் இடம்பெற்றுள்ள வரிசை எது?');
    expect(optionMatches(stem, 'க, உ மட்டும்'), isNull);

    expect(splitStem('கவனி: ௧. ஒன்று ௨. இரண்டு ௩. மூன்று').itemLabels, ['௧', '௨', '௩']);
    expect(splitStem('கவனி: (அ) முதல் (ஆ) இரண்டாம் (இ) மூன்றாம்').items, ['முதல்', 'இரண்டாம்', 'மூன்றாம்']);
    // A Tamil word before a full stop is not a label.
    expect(splitStem('அவன் வந்தான் அது. உண்மை இது. சரியா?').items, isEmpty);
  });

  test('stems without a 1, 2 … list stay as they are', () {
    for (final stem in [
      'Who wrote Thirukkural?',
      'In 1947. India became independent. Which year?',
      'The value of 2.5 + 1.5 is',
      'Only 1. one item here',
    ]) {
      final parts = splitStem(stem);
      expect(parts.items, isEmpty, reason: stem);
      expect(parts.lead, stem);
    }
  });

  test('a match option gives one value per stem item, otherwise null', () {
    expect(values(optionMatches(matchStem, 'பாதுகாப்பிடம் – துன்பநிலை – உறுதி – முறை')), ['பாதுகாப்பிடம்', 'துன்பநிலை', 'உறுதி', 'முறை']);
    expect(values(optionMatches(matchStem, 'a - b - c - d')), ['a', 'b', 'c', 'd']);
    expect(values(optionMatches(matchStem, 'பாதுகாப்பிடம் – துன்பநிலை')), isNull);
    expect(values(optionMatches('Who wrote Thirukkural?', 'a – b – c – d')), isNull);
    expect(values(optionMatches(matchStem, 'சோழ-பாண்டிய போர்')), isNull, reason: 'a hyphen inside a word is not a separator');
  });

  test('a second lettered column is split off, and "1-b, 2-a" options line up with it', () {
    const stem = 'பின்வரும் தொடர்களையும் அவற்றில் முதன்மையாகத் தென்படும் தொடை வகையையும் பொருத்துக: 1. ‘சுடர்–சுவர்’ 2. ‘பகல்–தகடு’ 3. ‘மனம்–தினம்’  a. இயைபு  b. மோனை  c. எதுகை';
    final parts = splitStem(stem);
    expect(parts.items, ['‘சுடர்–சுவர்’', '‘பகல்–தகடு’', '‘மனம்–தினம்’']);
    expect(parts.letters, ['இயைபு', 'மோனை', 'எதுகை']);
    expect(values(optionMatches(stem, 'ஒன்று–b, இரண்டு–c, மூன்று–a')), ['b. மோனை', 'c. எதுகை', 'a. இயைபு']);
    expect(values(optionMatches(stem, '1-b, 2-a, 3-c')), ['b. மோனை', 'a. இயைபு', 'c. எதுகை']);
    expect(values(optionMatches(stem, '2-b, 1-a, 3-c')), isNull, reason: 'out of order pairs stay as plain text');
    expect(values(optionMatches(stem, 'ஒன்று மட்டும்')), isNull);
  });

  test('review lists show each item on its own line', () {
    expect(stemAsLines('Pick: 1. A 2. B'), 'Pick:\n1. A\n2. B');
    expect(stemAsLines('Plain stem'), 'Plain stem');
    expect(stemAsLines('கவனி: க. அ உ. ஆ'), 'கவனி:\nக. அ\nஉ. ஆ');
    expect(stemAsLines('Match: 1. X 2. Y a. P b. Q'), 'Match:\n1. X\n2. Y\na. P\nb. Q');
  });

  testWidgets('the match question fits at 360dp with items and option values one per row', (tester) async {
    tester.view.physicalSize = const Size(360, 780);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    const option = 'பாதுகாப்பிடம் – துன்பநிலை – உறுதி – முறை';
    await tester.pumpWidget(AppScope(
      state: AppState(),
      child: MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: Column(children: [
              const QuestionStem(matchStem),
              Choice(letter: 'A', text: option, state: ChoiceState.idle, onPress: () {}, matches: optionMatches(matchStem, option)),
            ]),
          ),
        ),
      ),
    ));
    expect(tester.takeException(), isNull);
    expect(find.text('அரண்'), findsOneWidget);
    expect(find.text('பாங்கு'), findsOneWidget);
    expect(find.text('உறுதி'), findsOneWidget);
    expect(find.text('4'), findsNWidgets(2));
  });
}
